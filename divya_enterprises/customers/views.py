from datetime import date
from decimal import Decimal, InvalidOperation

from django.db.models import Q, Sum
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.text import slugify
from rest_framework import generics, permissions, status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminOrReadOnly, IsAdminUser, IsStaffUser
from billing.xlsx_export import INTEGER, MONEY, Column, brand_workbook_bytes, export_filename, xlsx_response
from billing.models import AuditLog, CreditNote, Payment
from inventory.models import Product
from .models import Customer, CustomerMRPPricing
from .serializers import CustomerMRPPricingSerializer, CustomerSerializer
from .statement_export import build_customer_statement_xlsx, business_header


def filter_customers(queryset, params):
    """Search / status filters shared by the customer list and its CSV exports."""
    params = params or {}
    search = (params.get("search") or "").strip()
    if search:
        queryset = queryset.filter(
            Q(name__icontains=search)
            | Q(contact_info__icontains=search)
            | Q(gstin__icontains=search)
        )
    status = (params.get("is_active") or "").strip().lower()
    if status:
        if status not in {"true", "false"}:
            raise ValidationError({"is_active": ["is_active must be 'true' or 'false'."]})
        queryset = queryset.filter(is_active=status == "true")
    return queryset


def _export_filters(params):
    """The list filters actually applied, for the export and its audit entry."""
    params = params or {}
    applied = {}
    for key in ("search", "is_active"):
        value = (params.get(key) or "").strip()
        if value:
            applied[key] = value
    return applied


def _filters_label(filters):
    """Human-readable line describing the list filters an export used."""
    parts = []
    if filters.get("is_active") == "true":
        parts.append("Active customers")
    elif filters.get("is_active") == "false":
        parts.append("Archived customers")
    if filters.get("search"):
        parts.append(f"Search: {filters['search']}")
    return " · ".join(parts) or "All customers"


class CustomerListCreateView(generics.ListCreateAPIView):
    serializer_class = CustomerSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        # Alphabetical by name; id is the tiebreak so customers sharing a
        # name still paginate in a stable order.
        queryset = Customer.objects.all().order_by("name", "id")
        return filter_customers(queryset, self.request.query_params)

    def perform_create(self, serializer):
        customer = serializer.save()
        AuditLog.objects.create(
            user=self.request.user,
            action="customer_created",
            entity_type="Customer",
            entity_id=customer.pk,
        )


class CustomerExportView(APIView):
    """Admin-only Excel of customer registration details (no balances).

    Columns are exactly the fields captured on the customer form. Honours the
    list page's search / status filters. Bulk personal data, so every export
    is written to the AuditLog.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    # Phone / State code / Pincode are text cells: no 9.82E+09 phones and no
    # lost leading zeros.
    COLUMNS = [
        Column("Name", width=34),
        Column("Phone", width=16),
        Column("Customer type", width=14),
        Column("GST registration", width=16),
        Column("GSTIN", width=18),
        Column("Address", width=44),
        Column("Shipping address", width=44),
        Column("State", width=16),
        Column("State code", width=11),
        Column("Pincode", width=10),
        Column("Credit limit", MONEY, width=14),
        Column("Credit days", INTEGER, width=12),
        Column("Regular customer", width=16),
    ]

    def get(self, request):
        filters = _export_filters(request.query_params)
        customers = filter_customers(Customer.objects.all(), filters).order_by("name", "id")
        rows = [
            [
                customer.name,
                customer.contact_info,
                customer.get_customer_type_display(),
                customer.get_gst_registration_type_display(),
                customer.gstin,
                customer.billing_address,
                customer.shipping_address,
                customer.state,
                customer.state_code,
                customer.pincode,
                customer.credit_limit,
                customer.credit_days,
                "Yes" if customer.is_regular else "No",
            ]
            for customer in customers
        ]
        AuditLog.objects.create(
            user=request.user,
            action="customers_exported",
            entity_type="Customer",
            entity_id=0,
            metadata={"row_count": len(rows), "filters": filters},
        )
        return xlsx_response(
            title="Customers",
            subtitle=_filters_label(filters),
            columns=self.COLUMNS,
            rows=rows,
            filename=export_filename("customers"),
        )


class CustomerOutstandingExportView(APIView):
    """Admin-only Excel: customer name, address, outstanding amount.

    The amount is Customer.outstanding_balance, the same property the rest of
    the app uses (no second formula). Only customers whose outstanding is not
    zero are included, sorted by name, honouring the list page's filters.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    COLUMNS = [
        Column("Customer name", width=36),
        Column("Address", width=50),
        Column("Outstanding amount", MONEY, width=20),
    ]

    def get(self, request):
        filters = _export_filters(request.query_params)
        customers = filter_customers(Customer.objects.all(), filters).order_by("name", "id")
        rows = []
        for customer in customers:
            outstanding = customer.outstanding_balance
            if outstanding != 0:
                rows.append([customer.name, customer.billing_address, outstanding])
        AuditLog.objects.create(
            user=request.user,
            action="customer_outstanding_exported",
            entity_type="Customer",
            entity_id=0,
            metadata={"row_count": len(rows), "filters": filters},
        )
        return xlsx_response(
            title="Customer outstanding",
            subtitle=_filters_label(filters),
            columns=self.COLUMNS,
            rows=rows,
            filename=export_filename("customer-outstanding"),
        )


class CustomerDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = Customer.objects.all()
    serializer_class = CustomerSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        customer = serializer.save()
        AuditLog.objects.create(
            user=self.request.user,
            action="customer_updated",
            entity_type="Customer",
            entity_id=customer.pk,
        )

    def perform_destroy(self, instance):
        # Customers referenced by invoices (PROTECT), payments (PROTECT), or
        # debit notes (PROTECT) can never be deleted; archive instead so
        # historical documents stay intact, matching the supplier pattern.
        instance.is_active = False
        instance.save(update_fields=["is_active", "updated_at"])
        AuditLog.objects.create(
            user=self.request.user,
            action="customer_archived",
            entity_type="Customer",
            entity_id=instance.pk,
        )


def _customer_credit_notes(customer):
    return (
        CreditNote.objects.filter(original_invoice__customer=customer)
        .select_related("original_invoice")
        .order_by("note_date", "id")
    )


def _parse_statement_dates(params):
    """Optional ?from= / ?to= (YYYY-MM-DD), as on the supplier ledger."""
    parsed = {}
    for name in ("from", "to"):
        raw = (params.get(name) or "").strip()
        if raw:
            try:
                parsed[name] = date.fromisoformat(raw)
            except ValueError:
                raise ValidationError({name: [f"{name} must use YYYY-MM-DD format."]})
        else:
            parsed[name] = None
    return parsed["from"], parsed["to"]


def _row_delta(row):
    return Decimal(row["debit"] or 0) - Decimal(row["credit"] or 0)


def _customer_statement(customer, from_date=None, to_date=None):
    """Authoritative running-balance ledger for a single customer.

    Debits increase what the customer owes (invoices, debit notes, payment
    reversals); credits decrease it (payments, credit notes). All rows and
    the running balance are computed here in the backend; the UI renders
    them verbatim.

    Mirrors inventory.supplier_ledger.supplier_statement: rows dated before
    ``from_date`` (and the undated customer opening balance, when a
    ``from_date`` is given) are summed into ``opening_balance`` (brought
    forward); rows after ``to_date`` are left out, so ``closing_balance`` is
    the balance as of ``to_date``. ``current_balance`` is always all-time.
    With no dates the statement is the full ledger, exactly as before.
    """
    rows = []

    if customer.opening_balance:
        opening = customer.opening_balance
        rows.append(
            {
                "date": None,
                "reference": "Opening balance",
                "type": "OPENING",
                "debit": opening if opening > 0 else None,
                "credit": -opening if opening < 0 else None,
                "kind": "opening",
            }
        )

    for invoice in customer.invoices.filter(state="POSTED").order_by("invoice_date", "id"):
        rows.append(
            {
                "date": invoice.invoice_date,
                "reference": invoice.invoice_number,
                "type": "INVOICE",
                "debit": invoice.total_amount,
                "credit": None,
                "kind": "invoice",
            }
        )

    for payment in customer.payments.order_by("payment_date", "id").prefetch_related("reversals"):
        rows.append(
            {
                "date": payment.payment_date,
                "reference": payment.invoice.invoice_number if payment.invoice_id else f"Payment #{payment.pk}",
                "type": "PAYMENT",
                "debit": None,
                "credit": payment.amount,
                "kind": "payment",
            }
        )
        for reversal in payment.reversals.all().order_by("id"):
            rows.append(
                {
                    "date": reversal.created_at.date(),
                    "reference": f"Reversal of payment #{payment.pk}",
                    "type": "PAYMENT_REVERSAL",
                    "debit": reversal.amount,
                    "credit": None,
                    "kind": "payment_reversal",
                }
            )

    for credit_note in _customer_credit_notes(customer):
        rows.append(
            {
                "date": credit_note.note_date,
                "reference": f"Credit note {credit_note.credit_note_number} · {credit_note.original_invoice.invoice_number}",
                "type": "CREDIT_NOTE",
                "debit": None,
                "credit": credit_note.total_amount,
                "kind": "credit_note",
            }
        )

    for debit_note in customer.debit_notes.order_by("created_at", "id"):
        rows.append(
            {
                "date": debit_note.created_at.date(),
                "reference": f"Debit note #{debit_note.pk}",
                "type": "DEBIT_NOTE",
                "debit": debit_note.amount,
                "credit": None,
                "kind": "debit_note",
            }
        )

    kind_order = {
        "opening": 0,
        "invoice": 1,
        "credit_note": 2,
        "payment": 3,
        "payment_reversal": 4,
        "debit_note": 5,
    }
    rows.sort(key=lambda row: (
        row["date"] is None,
        row["date"] or customer.created_at.date(),
        kind_order[row["kind"]],
    ))

    current = sum((_row_delta(row) for row in rows), Decimal("0.00"))

    opening = Decimal("0.00")
    in_range = []
    for row in rows:
        if from_date and (row["date"] is None or row["date"] < from_date):
            opening += _row_delta(row)
            continue
        if to_date and row["date"] is not None and row["date"] > to_date:
            continue
        in_range.append(row)

    balance = opening
    for row in in_range:
        balance += _row_delta(row)
        row["balance"] = balance
    return {
        "from": from_date,
        "to": to_date,
        "opening_balance": opening,
        "entries": in_range,
        "closing_balance": balance,
        "current_balance": current,
    }


class CustomerReportView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        invoices = customer.invoices.order_by("-invoice_date", "-id").values(
            "id", "invoice_number", "invoice_date", "payment_status", "total_amount", "state", "payment_type"
        )
        payments = (
            Payment.objects.filter(customer=customer)
            .select_related("invoice")
            .prefetch_related("reversals")
            .order_by("-payment_date", "-id")
        )
        payment_rows = []
        for payment in payments:
            reversed_amount = payment.reversals.aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
            payment_rows.append(
                {
                    "id": payment.pk,
                    "invoice_id": payment.invoice_id,
                    "invoice_number": payment.invoice.invoice_number if payment.invoice_id else None,
                    "amount": payment.amount,
                    "reversed_amount": reversed_amount,
                    "payment_date": payment.payment_date,
                    "notes": payment.notes,
                }
            )
        from_date, to_date = _parse_statement_dates(request.query_params)
        statement = _customer_statement(customer, from_date, to_date)
        return Response(
            {
                "customer_id": customer.id,
                "customer_name": customer.name,
                "is_active": customer.is_active,
                "credit_limit": customer.credit_limit,
                "outstanding_balance": customer.outstanding_balance,
                "available_credit": customer.available_credit,
                "invoices": list(invoices),
                "payments": payment_rows,
                "statement": statement["entries"],
                "statement_from": statement["from"],
                "statement_to": statement["to"],
                "statement_opening_balance": statement["opening_balance"],
                "statement_closing_balance": statement["closing_balance"],
                "statement_current_balance": statement["current_balance"],
                "business": business_header(),
            }
        )


class CustomerStatementExportView(APIView):
    """Printable customer statement of account (.xlsx); ?from= / ?to= optional.

    Mirrors SupplierLedgerExportView. Built from the same ledger as the
    customer report, so the closing balance with no ``to`` date equals
    Customer.outstanding_balance.
    """

    permission_classes = [IsStaffUser]

    def get(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        from_date, to_date = _parse_statement_dates(request.query_params)
        statement = _customer_statement(customer, from_date, to_date)
        xlsx_bytes = brand_workbook_bytes(build_customer_statement_xlsx(customer, statement, business_header()))
        stamp = (to_date or timezone.localdate()).strftime("%Y%m%d")
        filename = f"customer-statement-{slugify(customer.name) or customer.pk}-{stamp}.xlsx"
        response = HttpResponse(
            xlsx_bytes,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response


class CustomerMRPPricingListCreateView(APIView):
    """List customer MRP pricing slabs with active catalogue MRPs, or create/update a slab."""

    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        pricings = customer.mrp_pricings.all().order_by("mrp")

        # Distinct MRPs from active products in catalogue
        catalogue_mrps = list(
            Product.objects.filter(is_active=True, mrp__isnull=False)
            .values_list("mrp", flat=True)
            .distinct()
            .order_by("mrp")
        )

        return Response(
            {
                "customer_id": customer.id,
                "customer_name": customer.name,
                "pricing": CustomerMRPPricingSerializer(pricings, many=True).data,
                "available_mrps": [str(m) for m in catalogue_mrps],
            }
        )

    def post(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data or {})
        data["customer"] = customer.id

        mrp = data.get("mrp")
        rate_per_piece = data.get("rate_per_piece")
        is_active = data.get("is_active", True)

        if mrp is None:
            raise ValidationError({"mrp": ["MRP is required."]})
        if rate_per_piece is None:
            raise ValidationError({"rate_per_piece": ["Rate per piece is required."]})

        # If existing record for (customer, mrp), update it; otherwise create
        existing = customer.mrp_pricings.filter(mrp=Decimal(str(mrp))).first()
        if existing:
            serializer = CustomerMRPPricingSerializer(
                existing, data=data, partial=True
            )
            serializer.is_valid(raise_exception=True)
            instance = serializer.save()
            AuditLog.objects.create(
                user=request.user,
                action="customer_mrp_pricing_updated",
                entity_type="CustomerMRPPricing",
                entity_id=instance.pk,
            )
            return Response(serializer.data, status=status.HTTP_200_OK)

        serializer = CustomerMRPPricingSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        instance = serializer.save()
        AuditLog.objects.create(
            user=request.user,
            action="customer_mrp_pricing_created",
            entity_type="CustomerMRPPricing",
            entity_id=instance.pk,
        )
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class CustomerMRPPricingDetailView(generics.RetrieveUpdateDestroyAPIView):
    """Retrieve, update, or remove a specific customer MRP pricing record."""

    queryset = CustomerMRPPricing.objects.all()
    serializer_class = CustomerMRPPricingSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        instance = serializer.save()
        AuditLog.objects.create(
            user=self.request.user,
            action="customer_mrp_pricing_updated",
            entity_type="CustomerMRPPricing",
            entity_id=instance.pk,
        )

    def perform_destroy(self, instance):
        AuditLog.objects.create(
            user=self.request.user,
            action="customer_mrp_pricing_deleted",
            entity_type="CustomerMRPPricing",
            entity_id=instance.pk,
        )
        instance.delete()


class CustomerMRPPricingLookupView(APIView):
    """Quick lookup of a customer's configured selling rate for an MRP."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        mrp_raw = request.query_params.get("mrp")
        if not mrp_raw:
            return Response(
                {"configured": False, "mrp": None, "rate_per_piece": None},
                status=status.HTTP_200_OK,
            )
        try:
            mrp_dec = Decimal(str(mrp_raw))
        except (ValueError, TypeError, InvalidOperation):
            raise ValidationError({"mrp": ["Invalid MRP decimal format."]})

        pricing = customer.mrp_pricings.filter(mrp=mrp_dec, is_active=True).first()
        if pricing:
            return Response(
                {
                    "configured": True,
                    "mrp": str(pricing.mrp),
                    "rate_per_piece": str(pricing.rate_per_piece),
                }
            )
        return Response(
            {
                "configured": False,
                "mrp": str(mrp_dec),
                "rate_per_piece": None,
            }
        )
