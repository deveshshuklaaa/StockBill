from decimal import Decimal
import hashlib
import json
from datetime import date

from django.db.models import Count, Max, Q, Sum
from django.db.models.functions import Coalesce
from django.http import HttpResponse
from django.utils import timezone
from django.utils.text import slugify
from django.db import IntegrityError, transaction
from rest_framework import generics, permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser, IsStaffUser
from .models import AuditLog, BusinessProfile, CreditNote, Invoice, InvoiceIdempotencyKey, InvoiceLineItem, Payment
from .serializers import AuditLogSerializer, BusinessProfileSerializer, CreditNoteSerializer, InvoiceDetailSerializer, InvoiceSerializer, PaymentSerializer
from .services import (
    amend_invoice,
    build_item_summary_xlsx,
    build_selected_invoices_item_summary,
    cancel_invoice,
    check_invoice_correction_eligibility,
    delete_draft_invoice,
    post_invoice,
    reverse_payment,
    round_off_enabled,
    update_draft_invoice,
)
from .logo import MAX_UPLOAD_BYTES, STORED_CONTENT_TYPE, LogoError, normalize_logo
from .pdf import render_invoice_html
from .pdf_engine import build_invoice_a5_pdf
from .xlsx_export import brand_workbook_bytes


class BillingSettingsView(APIView):
    """GET /api/billing-settings/: the profile settings staff need to bill.

    The business profile itself is admin-only; this exposes just the
    round-off switch so the New Invoice screen can preview the rounded total.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response({"round_off_invoice_total": round_off_enabled()})


class BusinessProfileView(generics.RetrieveUpdateAPIView):
    """Single-row business profile used by invoices and the tax engine.

    Admin-only for both read and write: the profile drives GST place-of-supply
    and invoice snapshots, so it is configuration rather than shop data.
    """

    serializer_class = BusinessProfileSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get_object(self):
        return _get_or_create_profile()

    def perform_update(self, serializer):
        serializer.save()
        AuditLog.objects.create(
            user=self.request.user,
            action="business_profile_updated",
            entity_type="BusinessProfile",
            entity_id=serializer.instance.pk,
        )


def _get_or_create_profile():
    profile = BusinessProfile.objects.first()
    if profile is None:
        profile = BusinessProfile.objects.create(
            business_name="",
            gstin="",
            registered_address="",
            state="",
            state_code="",
        )
    return profile


class BusinessProfileLogoView(APIView):
    """The shop logo printed on invoices, stored in the database.

    GET: the image (any signed-in user, so staff screens can show it).
    POST (multipart field "logo") and DELETE: admins only, audit-logged.
    Uploads are validated and re-encoded by billing.logo.normalize_logo.
    """

    parser_classes = [MultiPartParser, FormParser]

    def get_permissions(self):
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return [permissions.IsAuthenticated()]
        return [permissions.IsAuthenticated(), IsAdminUser()]

    def get(self, request):
        profile = BusinessProfile.objects.only("logo", "logo_content_type").first()
        if profile is None or not profile.logo:
            return Response({"detail": "No logo has been uploaded."}, status=status.HTTP_404_NOT_FOUND)
        response = HttpResponse(bytes(profile.logo), content_type=profile.logo_content_type or STORED_CONTENT_TYPE)
        response["Cache-Control"] = "private, no-cache"
        return response

    def post(self, request):
        upload = request.FILES.get("logo")
        if upload is None:
            raise ValidationError({"logo": ["Choose a PNG or JPEG file to upload."]})
        if upload.size > MAX_UPLOAD_BYTES:
            raise ValidationError({"logo": ["The logo must be 2 MB or smaller."]})
        try:
            png = normalize_logo(upload.read())
        except LogoError as error:
            raise ValidationError({"logo": [str(error)]}) from None
        with transaction.atomic():
            profile = _get_or_create_profile()
            profile.logo = png
            profile.logo_content_type = STORED_CONTENT_TYPE
            profile.logo_updated_at = timezone.now()
            profile.save(update_fields=["logo", "logo_content_type", "logo_updated_at"])
            AuditLog.objects.create(
                user=request.user, action="business_logo_uploaded", entity_type="BusinessProfile",
                entity_id=profile.pk, metadata={"bytes_stored": len(png)},
            )
        return Response({"has_logo": True, "logo_updated_at": profile.logo_updated_at}, status=status.HTTP_201_CREATED)

    def delete(self, request):
        profile = BusinessProfile.objects.first()
        if profile is None or not profile.logo:
            return Response(status=status.HTTP_204_NO_CONTENT)
        with transaction.atomic():
            profile.logo = None
            profile.logo_content_type = ""
            profile.logo_updated_at = timezone.now()
            profile.save(update_fields=["logo", "logo_content_type", "logo_updated_at"])
            AuditLog.objects.create(
                user=request.user, action="business_logo_removed", entity_type="BusinessProfile", entity_id=profile.pk,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)


class AuditLogListView(generics.ListAPIView):
    """Admin-only, read-only audit trail with server-side filters."""

    serializer_class = AuditLogSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get_queryset(self):
        queryset = AuditLog.objects.select_related("user").all()
        params = self.request.query_params or {}
        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(action__icontains=search)
                | Q(entity_type__icontains=search)
                | Q(user__username__icontains=search)
            )
        entity_type = (params.get("entity_type") or "").strip()
        if entity_type:
            queryset = queryset.filter(entity_type__iexact=entity_type)
        action = (params.get("action") or "").strip()
        if action:
            queryset = queryset.filter(action__iexact=action)
        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: [f"{name} must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(created_at__date__gte=from_date)
        if to_date:
            queryset = queryset.filter(created_at__date__lte=to_date)
        return queryset


class InvoiceListCreateView(generics.ListCreateAPIView):
    # -id tiebreak: created_at is the transaction-start timestamp, so rows
    # created in one transaction share a value and need a stable ordering.
    queryset = (
        Invoice.objects
        .select_related("customer", "created_by", "replacement_invoice", "amended_from_invoice", "source_warehouse")
        .prefetch_related("line_items__product")
        .all()
        .order_by("-created_at", "-id")
    )
    serializer_class = InvoiceSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        queryset = super().get_queryset()
        params = self.request.query_params or {}

        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(invoice_number__icontains=search)
                | Q(customer_name_snapshot__icontains=search)
                | Q(customer__name__icontains=search)
                | Q(notes__icontains=search)
            )
        state = (params.get("state") or "").strip()
        if state:
            if state not in {choice[0] for choice in Invoice.STATE_CHOICES}:
                raise ValidationError({"state": ["state must be one of DRAFT, POSTED, CANCELLED."]})
            queryset = queryset.filter(state=state)
        payment_type = (params.get("payment_type") or "").strip()
        if payment_type:
            if payment_type not in {choice[0] for choice in Invoice.PAYMENT_TYPE_CHOICES}:
                raise ValidationError({"payment_type": ["payment_type must be cash or credit."]})
            queryset = queryset.filter(payment_type=payment_type)
        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: [f"{name} must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(invoice_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(invoice_date__lte=to_date)
        return queryset

    def create(self, request, *args, **kwargs):
        idempotency_key = request.headers.get("Idempotency-Key")
        if not idempotency_key:
            return super().create(request, *args, **kwargs)
        request_hash = hashlib.sha256(
            json.dumps(request.data, sort_keys=True, separators=(",", ":"), default=str).encode()
        ).hexdigest()
        existing = InvoiceIdempotencyKey.objects.select_related("invoice").filter(key=idempotency_key).first()
        if existing:
            if existing.request_hash != request_hash:
                return Response({"detail": "Idempotency-Key was already used with a different request."}, status=status.HTTP_409_CONFLICT)
            return Response(self.get_serializer(existing.invoice).data, status=status.HTTP_200_OK)
        try:
            with transaction.atomic():
                serializer = self.get_serializer(data=request.data)
                serializer.is_valid(raise_exception=True)
                invoice = serializer.save()
                InvoiceIdempotencyKey.objects.create(key=idempotency_key, request_hash=request_hash, invoice=invoice)
        except IntegrityError:
            existing = InvoiceIdempotencyKey.objects.select_related("invoice").get(key=idempotency_key)
            if existing.request_hash != request_hash:
                return Response({"detail": "Idempotency-Key was already used with a different request."}, status=status.HTTP_409_CONFLICT)
            return Response(self.get_serializer(existing.invoice).data, status=status.HTTP_200_OK)
        headers = self.get_success_headers(serializer.data)
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)


class InvoiceDetailView(generics.RetrieveAPIView):
    queryset = (
        Invoice.objects
        .select_related("customer", "created_by", "replacement_invoice", "amended_from_invoice", "source_warehouse")
        .prefetch_related("line_items")
        .all()
    )
    serializer_class = InvoiceDetailSerializer
    permission_classes = [permissions.IsAuthenticated]


class PaymentListCreateView(generics.ListCreateAPIView):
    serializer_class = PaymentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        queryset = Payment.objects.select_related("customer", "invoice").prefetch_related("reversals").all().order_by("-created_at")
        params = self.request.query_params or {}
        customer = (params.get("customer") or "").strip()
        if customer:
            if not customer.isdigit():
                raise ValidationError({"customer": ["customer must be a numeric id."]})
            queryset = queryset.filter(customer_id=int(customer))
        invoice = (params.get("invoice") or "").strip()
        if invoice:
            if not invoice.isdigit():
                raise ValidationError({"invoice": ["invoice must be a numeric id."]})
            queryset = queryset.filter(invoice_id=int(invoice))
        payment_method = (params.get("payment_method") or "").strip()
        if payment_method:
            if payment_method not in {choice[0] for choice in Payment.METHOD_CHOICES}:
                raise ValidationError({"payment_method": ["payment_method must be cash, upi, bank, card, or cheque."]})
            queryset = queryset.filter(payment_method=payment_method)
        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: [f"{name} must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(payment_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(payment_date__lte=to_date)
        return queryset


class PaymentDetailView(generics.RetrieveAPIView):
    queryset = Payment.objects.select_related("customer", "invoice").all()
    serializer_class = PaymentSerializer
    permission_classes = [permissions.IsAuthenticated]


class CreditNoteListCreateView(generics.ListCreateAPIView):
    queryset = CreditNote.objects.select_related("original_invoice", "created_by", "destination_warehouse").prefetch_related("line_items").all().order_by("-created_at")
    serializer_class = CreditNoteSerializer
    permission_classes = [permissions.IsAuthenticated]


class CreditNoteDetailView(generics.RetrieveAPIView):
    queryset = CreditNote.objects.select_related("original_invoice", "created_by", "destination_warehouse").prefetch_related("line_items").all()
    serializer_class = CreditNoteSerializer
    permission_classes = [permissions.IsAuthenticated]


class InvoicePdfView(generics.GenericAPIView):
    queryset = Invoice.objects.select_related("customer").prefetch_related("line_items__product").all()
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, *args, **kwargs):
        invoice = self.get_object()
        copy_type = request.query_params.get("copy", "original").strip().lower()
        if copy_type not in ["original", "duplicate", "triplicate", "reprint"]:
            copy_type = "original"
        pdf_bytes = build_invoice_a5_pdf(invoice, copy_type=copy_type)
        number_slug = slugify(invoice.invoice_number) if invoice.invoice_number else f"draft-{invoice.pk}"
        filename = f"invoice-{number_slug}-{slugify(copy_type)}.pdf"
        disposition = request.query_params.get("disposition", "inline").strip().lower()
        if disposition not in ["inline", "attachment"]:
            disposition = "inline"
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'{disposition}; filename="{filename}"'
        return response


class InvoiceCancelView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def post(self, request, pk):
        reason = request.data.get("reason", "").strip()
        if not reason:
            return Response({"reason": "A cancellation reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        invoice = cancel_invoice(invoice_id=pk, cancelled_by=request.user, reason=reason)
        return Response(InvoiceDetailSerializer(invoice).data)


class InvoiceDraftCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = InvoiceSerializer(data=request.data, context={"request": request, "invoice_state": Invoice.STATE_DRAFT})
        serializer.is_valid(raise_exception=True)
        return Response(InvoiceSerializer(serializer.save()).data, status=status.HTTP_201_CREATED)


class InvoicePostView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        invoice = post_invoice(invoice_id=pk, posted_by=request.user)
        return Response(InvoiceDetailSerializer(invoice).data)


class PaymentReverseView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def post(self, request, pk):
        reason = request.data.get("reason", "").strip()
        if not reason:
            return Response({"reason": "A reversal reason is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            reversal = reverse_payment(
                payment_id=pk,
                amount=request.data.get("amount"),
                reversed_by=request.user,
                reason=reason,
            )
        except (TypeError, ValueError):
            return Response({"amount": "A valid reversal amount is required."}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"id": reversal.id, "payment": reversal.payment_id, "amount": reversal.amount, "reason": reversal.reason}, status=status.HTTP_201_CREATED)


class InvoiceDraftUpdateView(APIView):
    """PATCH a DRAFT invoice's lines and header fields.

    Replaces all existing lines atomically. Does not touch stock, payments,
    ledger, or WAC — the draft is still uncommitted.
    """
    permission_classes = [permissions.IsAuthenticated]

    def patch(self, request, pk):
        try:
            invoice = Invoice.objects.get(pk=pk)
        except Invoice.DoesNotExist:
            return Response({"detail": "Invoice not found."}, status=status.HTTP_404_NOT_FOUND)
        if invoice.state != Invoice.STATE_DRAFT:
            return Response({"state": "Only draft invoices can be edited."}, status=status.HTTP_400_BAD_REQUEST)

        # Parse line items from request the same way InvoiceSerializer does
        line_items_raw = request.data.get("line_items", [])
        if not line_items_raw:
            return Response({"line_items": "At least one line item is required."}, status=status.HTTP_400_BAD_REQUEST)

        from inventory.models import Product
        line_items = []
        for raw in line_items_raw:
            try:
                product = Product.objects.get(pk=raw["product"])
            except (Product.DoesNotExist, KeyError):
                return Response({"line_items": f"Product {raw.get('product')} not found."}, status=status.HTTP_400_BAD_REQUEST)
            line_items.append({
                "product": product,
                "quantity": raw.get("quantity", 1),
                "sales_unit_name": raw.get("sales_unit_name", "piece"),
                "conversion_factor": raw.get("conversion_factor", 1),
                "rate_charged": raw.get("rate_charged", 0),
                "discount_amount": raw.get("discount_amount", 0),
                "tax_rate": raw.get("tax_rate"),
            })

        customer_id = request.data.get("customer")
        from customers.models import Customer
        customer = None
        if customer_id:
            try:
                customer = Customer.objects.get(pk=customer_id)
            except Customer.DoesNotExist:
                return Response({"customer": "Customer not found."}, status=status.HTTP_400_BAD_REQUEST)

        payment_type = request.data.get("payment_type", "cash")
        tax_mode = request.data.get("tax_mode", Invoice.TAX_MODE_EXCLUSIVE)
        place_of_supply = request.data.get("place_of_supply", "")
        notes = request.data.get("notes", "")

        # Optional: absent keeps the draft's warehouse; null resets it to Main.
        extra = {}
        if "source_warehouse" in request.data:
            field = InvoiceSerializer().fields["source_warehouse"]
            try:
                extra["source_warehouse"] = field.run_validation(request.data.get("source_warehouse"))
            except ValidationError as exc:
                return Response({"source_warehouse": exc.detail}, status=status.HTTP_400_BAD_REQUEST)

        try:
            updated = update_draft_invoice(
                invoice_id=pk,
                customer=customer,
                payment_type=payment_type,
                line_items=line_items,
                notes=notes,
                updated_by=request.user,
                place_of_supply=place_of_supply,
                tax_mode=tax_mode,
                **extra,
            )
        except Exception as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(InvoiceSerializer(updated).data)

    def delete(self, request, pk):
        try:
            delete_draft_invoice(invoice_id=pk, deleted_by=request.user)
            return Response({"detail": "Draft invoice deleted successfully."}, status=status.HTTP_200_OK)
        except Invoice.DoesNotExist:
            return Response({"detail": "Invoice not found."}, status=status.HTTP_404_NOT_FOUND)
        except PermissionDenied as exc:
            detail_msg = exc.detail if hasattr(exc, "detail") else str(exc)
            return Response({"detail": str(detail_msg)}, status=status.HTTP_403_FORBIDDEN)
        except (ValidationError, ValueError) as exc:
            msg = exc.detail if hasattr(exc, "detail") else str(exc)
            return Response({"state": "Only draft invoices can be deleted.", "detail": msg}, status=status.HTTP_400_BAD_REQUEST)


class InvoiceCorrectionEligibilityView(APIView):
    """Return whether an invoice is eligible for amendment.

    Eligible means: POSTED, no payments, no credit notes, no existing replacement.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        eligible, reason = check_invoice_correction_eligibility(pk)
        return Response({"eligible": eligible, "reason": reason})


class InvoiceAmendView(APIView):
    """Atomically cancel a POSTED invoice and create a replacement.

    Admin-only. Blocked if any payment or credit note exists against the invoice.
    The replacement draws the next number from the server-side GST series;
    any client-supplied invoice_number is ignored. The original is preserved.
    """
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def post(self, request, pk):
        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response({"reason": "A correction reason is required."}, status=status.HTTP_400_BAD_REQUEST)

        line_items_raw = request.data.get("line_items", [])
        if not line_items_raw:
            return Response({"line_items": "At least one line item is required."}, status=status.HTTP_400_BAD_REQUEST)

        from inventory.models import Product
        line_items = []
        for raw in line_items_raw:
            try:
                product = Product.objects.get(pk=raw["product"])
            except (Product.DoesNotExist, KeyError):
                return Response({"line_items": f"Product {raw.get('product')} not found."}, status=status.HTTP_400_BAD_REQUEST)
            line_items.append({
                "product": product,
                "quantity": raw.get("quantity", 1),
                "sales_unit_name": raw.get("sales_unit_name", "piece"),
                "conversion_factor": raw.get("conversion_factor", 1),
                "rate_charged": raw.get("rate_charged", 0),
                "discount_amount": raw.get("discount_amount", 0),
                "tax_rate": raw.get("tax_rate"),
            })

        customer_id = request.data.get("customer")
        from customers.models import Customer
        customer = None
        if customer_id:
            try:
                customer = Customer.objects.get(pk=customer_id)
            except Customer.DoesNotExist:
                return Response({"customer": "Customer not found."}, status=status.HTTP_400_BAD_REQUEST)

        payment_type = request.data.get("payment_type", "cash")
        tax_mode = request.data.get("tax_mode", Invoice.TAX_MODE_EXCLUSIVE)
        place_of_supply = request.data.get("place_of_supply", "")
        notes = request.data.get("notes", "")

        try:
            with transaction.atomic():
                original, replacement = amend_invoice(
                    invoice_id=pk,
                    corrected_line_items=line_items,
                    customer=customer,
                    payment_type=payment_type,
                    notes=notes,
                    place_of_supply=place_of_supply,
                    tax_mode=tax_mode,
                    amended_by=request.user,
                    reason=reason,
                )
        except ValidationError as exc:
            return Response(exc.detail, status=status.HTTP_400_BAD_REQUEST)
        except Exception as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "original": InvoiceSerializer(original).data,
                "replacement": InvoiceSerializer(replacement).data,
            },
            status=status.HTTP_201_CREATED,
        )


class InvoiceItemSummaryView(APIView):
    """Authoritative item-wise quantity summary of selected POSTED invoices.

    Aggregates base_quantity (pieces/base units) grouped by Product.id in PostgreSQL / Django ORM.
    Excludes DRAFT and CANCELLED invoices.
    """

    permission_classes = [permissions.IsAuthenticated, IsStaffUser]

    def post(self, request):
        invoice_ids = request.data.get("invoice_ids")
        summary_data = build_selected_invoices_item_summary(invoice_ids)
        return Response(summary_data, status=status.HTTP_200_OK)


class InvoiceItemSummaryExportView(APIView):
    """Generate and download Excel (.xlsx) item-wise summary for selected POSTED invoices."""

    permission_classes = [permissions.IsAuthenticated, IsStaffUser]

    def post(self, request):
        invoice_ids = request.data.get("invoice_ids")
        summary_data = build_selected_invoices_item_summary(invoice_ids)
        xlsx_bytes = brand_workbook_bytes(build_item_summary_xlsx(summary_data))

        date_str = timezone.localdate().strftime("%Y-%m-%d")
        filename = f"StockBill_Item_Wise_Summary_{date_str}.xlsx"

        response = HttpResponse(
            xlsx_bytes,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response
