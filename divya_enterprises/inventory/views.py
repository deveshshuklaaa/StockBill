from datetime import date
from decimal import Decimal, InvalidOperation
import hashlib
import json

from django.db import IntegrityError, models, transaction
from django.db.models import Q
from rest_framework import generics, permissions, status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from accounts.permissions import IsAdminUser
from billing.models import AuditLog
from .attribute_services import get_category_schema
from .models import (
    AttributeChoice,
    AttributeDefinition,
    Category,
    CategoryAttribute,
    InventoryBalance,
    OpeningStock,
    OpeningStockIdempotencyKey,
    Product,
    PurchaseInvoice,
    PurchaseIdempotencyKey,
    StockAdjustment,
    StockAdjustmentIdempotencyKey,
    StockLedger,
    Supplier,
    SupplierPurchasePricing,
    TaxRate,
    Warehouse,
    WarehouseTransfer,
    WarehouseTransferIdempotencyKey,
    WarehouseTransferLineItem,
)
from .permissions import IsAdminOrReadOnly
from .purchase_services import cancel_purchase, delete_purchase, post_purchase
from .serializers import (
    AttributeChoiceSerializer,
    AttributeDefinitionSerializer,
    CategoryAttributeSerializer,
    CategorySerializer,
    InventoryBalanceSerializer,
    OpeningStockCreateSerializer,
    OpeningStockSerializer,
    ProductPublicSerializer,
    ProductSerializer,
    PurchaseInvoiceCreateSerializer,
    PurchaseInvoiceDetailSerializer,
    PurchaseInvoiceSerializer,
    PurchaseInvoiceUpdateSerializer,
    StockAdjustmentCreateSerializer,
    StockAdjustmentSerializer,
    StockLedgerSerializer,
    SupplierPurchasePricingSerializer,
    SupplierSerializer,
    TaxRateSerializer,
    WarehouseSerializer,
    WarehouseTransferCreateSerializer,
    WarehouseTransferSerializer,
)


def _audit(request, action, entity, entity_id):
    AuditLog.objects.create(
        user=request.user if request.user.is_authenticated else None,
        action=action,
        entity_type=entity,
        entity_id=entity_id,
    )


_INVALID = object()


def _typed_value_column(definition):
    """Map an AttributeDefinition data type to its ProductAttributeValue column."""
    mapping = {
        AttributeDefinition.TYPE_TEXT: "value_text",
        AttributeDefinition.TYPE_INTEGER: "value_integer",
        AttributeDefinition.TYPE_DECIMAL: "value_number",
        AttributeDefinition.TYPE_BOOLEAN: "value_boolean",
        AttributeDefinition.TYPE_DATE: "value_date",
        AttributeDefinition.TYPE_CHOICE: "value_choice__value",
    }
    return mapping.get(definition.data_type)


def _filter_typed_value(definition, raw):
    """Coerce a filter parameter to the attribute's type; _INVALID means unparseable."""
    from .models import AttributeChoice

    data_type = definition.data_type
    try:
        if data_type == AttributeDefinition.TYPE_TEXT:
            return str(raw).strip()
        if data_type == AttributeDefinition.TYPE_INTEGER:
            return int(str(raw).strip())
        if data_type == AttributeDefinition.TYPE_DECIMAL:
            return Decimal(str(raw).strip())
        if data_type == AttributeDefinition.TYPE_BOOLEAN:
            lowered = str(raw).strip().lower()
            if lowered in {"true", "1", "yes"}:
                return True
            if lowered in {"false", "0", "no"}:
                return False
            return _INVALID
        if data_type == AttributeDefinition.TYPE_DATE:
            return date.fromisoformat(str(raw).strip())
        if data_type == AttributeDefinition.TYPE_CHOICE:
            choice = AttributeChoice.objects.filter(
                attribute_definition=definition, value=str(raw).strip()
            ).first()
            if choice is None:
                return _INVALID
            # The filter matches on value_choice__value, so return the raw value string.
            return choice.value
    except (ValueError, TypeError, InvalidOperation):
        return _INVALID
    return _INVALID


class CategoryListCreateView(generics.ListCreateAPIView):
    queryset = Category.objects.all().order_by("name")
    serializer_class = CategorySerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_create(self, serializer):
        category = serializer.save()
        _audit(self.request, "category_created", "Category", category.pk)


class CategoryDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = Category.objects.all()
    serializer_class = CategorySerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        was_active = serializer.instance.is_active
        category = serializer.save()
        if was_active and not category.is_active:
            _audit(self.request, "category_deactivated", "Category", category.pk)
        else:
            _audit(self.request, "category_updated", "Category", category.pk)

    def perform_destroy(self, instance):
        if instance.products.exists():
            from rest_framework.exceptions import ValidationError

            raise ValidationError(
                {
                    "detail": "Category has products and cannot be deleted; deactivate it instead."
                }
            )
        _audit(self.request, "category_deleted", "Category", instance.pk)
        instance.delete()


class CategorySchemaView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        category = generics.get_object_or_404(Category, pk=pk)
        return Response(get_category_schema(category))


class TaxRateListView(generics.ListAPIView):
    """Read-only tax configuration list used by product forms."""

    queryset = TaxRate.objects.filter(is_active=True).order_by("rate")
    serializer_class = TaxRateSerializer
    permission_classes = [permissions.IsAuthenticated]


class TaxRateAdminListCreateView(generics.ListCreateAPIView):
    """Admin-only tax rate management: list all (active/inactive), create new."""

    queryset = TaxRate.objects.all().order_by("rate")
    serializer_class = TaxRateSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def perform_create(self, serializer):
        tax_rate = serializer.save()
        _audit(self.request, "tax_rate_created", "TaxRate", tax_rate.pk)


class TaxRateAdminDetailView(generics.RetrieveUpdateAPIView):
    """Admin-only: retrieve, update (including is_active flag) individual tax rates."""

    queryset = TaxRate.objects.all()
    serializer_class = TaxRateSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def perform_update(self, serializer):
        was_active = serializer.instance.is_active
        tax_rate = serializer.save()
        action = "tax_rate_updated"
        if not was_active and tax_rate.is_active:
            action = "tax_rate_activated"
        elif was_active and not tax_rate.is_active:
            action = "tax_rate_deactivated"
        _audit(self.request, action, "TaxRate", tax_rate.pk)


class WarehouseSummaryView(APIView):
    """Read-only per-warehouse inventory summary derived from InventoryBalance.

    Stock value is quantity_on_hand x average_cost summed per warehouse —
    the same authoritative WAC basis the inventory service maintains.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        summaries = []
        warehouses = Warehouse.objects.all().order_by("name")
        balance_rows = (
            InventoryBalance.objects.filter(quantity_on_hand__gt=0)
            .values("warehouse_id")
            .annotate(
                product_count=models.Count("product", distinct=True),
                total_quantity=models.Sum("quantity_on_hand"),
                total_value=models.Sum(
                    models.F("quantity_on_hand") * models.F("average_cost")
                ),
            )
        )
        by_warehouse = {row["warehouse_id"]: row for row in balance_rows}
        for warehouse in warehouses:
            row = by_warehouse.get(warehouse.pk)
            summaries.append(
                {
                    "warehouse": warehouse.pk,
                    "id": warehouse.pk,
                    "name": warehouse.name,
                    "code": warehouse.code,
                    "address": warehouse.address,
                    "state": warehouse.state,
                    "state_code": warehouse.state_code,
                    "is_active": warehouse.is_active,
                    "is_sellable": warehouse.is_sellable,
                    "product_count": row["product_count"] if row else 0,
                    "total_quantity": row["total_quantity"] if row else Decimal("0.000"),
                    "total_value": (
                        row["total_value"].quantize(Decimal("0.01"))
                        if row and row["total_value"] is not None
                        else Decimal("0.00")
                    ),
                    "created_at": warehouse.created_at,
                    "updated_at": warehouse.updated_at,
                }
            )
        return Response(summaries)


class AttributeDefinitionListCreateView(generics.ListCreateAPIView):
    queryset = (
        AttributeDefinition.objects.prefetch_related("choices").all().order_by("name")
    )
    serializer_class = AttributeDefinitionSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_create(self, serializer):
        definition = serializer.save()
        _audit(
            self.request,
            "attribute_definition_created",
            "AttributeDefinition",
            definition.pk,
        )


class AttributeDefinitionDetailView(generics.RetrieveUpdateAPIView):
    queryset = AttributeDefinition.objects.prefetch_related("choices").all()
    serializer_class = AttributeDefinitionSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        definition = serializer.save()
        _audit(
            self.request,
            "attribute_definition_updated",
            "AttributeDefinition",
            definition.pk,
        )


class AttributeChoiceListCreateView(generics.ListCreateAPIView):
    """Manage allowed option values for CHOICE attributes."""

    serializer_class = AttributeChoiceSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        queryset = AttributeChoice.objects.select_related("attribute_definition").all()
        attribute_id = self.request.query_params.get("attribute")
        if attribute_id:
            queryset = queryset.filter(attribute_definition_id=attribute_id)
        return queryset.order_by("attribute_definition__name", "display_order", "value")

    def perform_create(self, serializer):
        choice = serializer.save()
        _audit(
            self.request,
            "attribute_choice_created",
            "AttributeChoice",
            choice.pk,
        )


class AttributeChoiceDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = AttributeChoice.objects.select_related("attribute_definition").all()
    serializer_class = AttributeChoiceSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        choice = serializer.save()
        _audit(self.request, "attribute_choice_updated", "AttributeChoice", choice.pk)

    def perform_destroy(self, instance):
        _audit(self.request, "attribute_choice_deleted", "AttributeChoice", instance.pk)
        instance.delete()


class CategoryAttributeListCreateView(generics.ListCreateAPIView):
    serializer_class = CategoryAttributeSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        return (
            CategoryAttribute.objects.filter(category_id=self.kwargs["category_pk"])
            .select_related("category", "attribute_definition")
            .prefetch_related("attribute_definition__choices")
            .order_by("display_order", "attribute_definition__name")
        )

    def get_serializer(self, *args, **kwargs):
        # Inject the URL category so DRF's unique-together validator sees both fields.
        if isinstance(kwargs.get("data"), dict):
            kwargs["data"] = {**kwargs["data"], "category": self.kwargs["category_pk"]}
        return super().get_serializer(*args, **kwargs)

    def perform_create(self, serializer):
        assignment = serializer.save(category_id=self.kwargs["category_pk"])
        _audit(
            self.request,
            "category_attribute_assigned",
            "CategoryAttribute",
            assignment.pk,
        )


class CategoryAttributeDetailView(generics.RetrieveUpdateDestroyAPIView):
    serializer_class = CategoryAttributeSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        return (
            CategoryAttribute.objects.filter(category_id=self.kwargs["category_pk"])
            .select_related("category", "attribute_definition")
            .prefetch_related("attribute_definition__choices")
        )

    def perform_update(self, serializer):
        assignment = serializer.save()
        _audit(
            self.request,
            "category_attribute_updated",
            "CategoryAttribute",
            assignment.pk,
        )

    def perform_destroy(self, instance):
        _audit(
            self.request, "category_attribute_removed", "CategoryAttribute", instance.pk
        )
        instance.delete()


class ProductListCreateView(generics.ListCreateAPIView):
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_serializer_class(self):
        if self.request.user.normalized_role == User.ROLE_STAFF:
            return ProductPublicSerializer
        return ProductSerializer

    def get_queryset(self):
        queryset = (
            Product.objects.select_related("catalogue_category", "supplier", "tax")
            .prefetch_related(
                "attribute_values__attribute_definition",
                "attribute_values__value_choice",
            )
            .all()
            .order_by("name")
        )
        queryset = self._apply_filters(queryset)
        return self._apply_dynamic_filters(queryset)

    def _apply_filters(self, queryset):
        """Server-side search/category/status filters applied across the whole catalogue."""
        params = self.request.query_params or {}
        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(name__icontains=search)
                | Q(sku__icontains=search)
                | Q(brand__icontains=search)
            )
        category = (params.get("category") or "").strip()
        if category:
            if not category.isdigit():
                raise ValidationError({"category": ["Category must be a numeric id."]})
            queryset = queryset.filter(catalogue_category_id=int(category))
        status = (params.get("is_active") or "").strip().lower()
        if status:
            if status not in {"true", "false"}:
                raise ValidationError(
                    {"is_active": ["is_active must be 'true' or 'false'."]}
                )
            queryset = queryset.filter(is_active=status == "true")
        return queryset

    def _apply_dynamic_filters(self, queryset):
        """Support ?attr_<code>=<value> filters for attributes flagged filterable."""
        for key, raw in (self.request.query_params or {}).items():
            if not key.startswith("attr_") or raw in (None, ""):
                continue
            code = key[len("attr_") :]
            definition = AttributeDefinition.objects.filter(code=code).first()
            if definition is None:
                continue
            # Only categories that flag this attribute as filterable may be matched.
            allowed_categories = list(
                CategoryAttribute.objects.filter(
                    attribute_definition=definition, is_filterable=True
                ).values_list("category_id", flat=True)
            )
            if not allowed_categories:
                continue
            column = _typed_value_column(definition)
            value = _filter_typed_value(definition, raw)
            if column is None or value is _INVALID:
                continue
            queryset = queryset.filter(
                catalogue_category_id__in=allowed_categories,
                attribute_values__attribute_definition=definition,
                **{f"attribute_values__{column}": value},
            )
        return queryset


class ProductDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = (
        Product.objects.select_related("catalogue_category", "supplier", "tax")
        .prefetch_related(
            "attribute_values__attribute_definition", "attribute_values__value_choice"
        )
        .all()
    )
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_serializer_class(self):
        if self.request.user.normalized_role == User.ROLE_STAFF:
            return ProductPublicSerializer
        return ProductSerializer

    def perform_destroy(self, instance):
        instance.is_active = False
        instance.save(update_fields=["is_active", "updated_at"])
        _audit(self.request, "product_archived", "Product", instance.pk)


class SupplierListCreateView(generics.ListCreateAPIView):
    queryset = Supplier.objects.all().order_by("name")
    serializer_class = SupplierSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        queryset = Supplier.objects.all().order_by("name")
        params = self.request.query_params or {}
        status_param = (params.get("is_active") or "").strip().lower()
        if status_param:
            if status_param not in {"true", "false"}:
                raise ValidationError(
                    {"is_active": ["is_active must be 'true' or 'false'."]}
                )
            queryset = queryset.filter(is_active=status_param == "true")
        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(name__icontains=search)
                | Q(gstin__icontains=search)
                | Q(contact_info__icontains=search)
            )
        return queryset

    def perform_create(self, serializer):
        supplier = serializer.save()
        _audit(self.request, "supplier_created", "Supplier", supplier.pk)


class SupplierDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        supplier = serializer.save()
        _audit(self.request, "supplier_updated", "Supplier", supplier.pk)

    def perform_destroy(self, instance):
        # Suppliers referenced by purchases or products can never be deleted;
        # archive instead so history stays intact.
        instance.is_active = False
        instance.save(update_fields=["is_active"])
        _audit(self.request, "supplier_archived", "Supplier", instance.pk)


class SupplierPurchasePricingListCreateView(APIView):
    """List supplier purchase pricing slabs with active catalogue MRPs, or create/update a slab."""

    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get(self, request, pk):
        from django.shortcuts import get_object_or_404
        supplier = get_object_or_404(Supplier, pk=pk)
        pricings = supplier.purchase_pricings.all().order_by("mrp")

        catalogue_mrps = list(
            Product.objects.filter(is_active=True, mrp__isnull=False)
            .values_list("mrp", flat=True)
            .distinct()
            .order_by("mrp")
        )

        return Response(
            {
                "supplier_id": supplier.id,
                "supplier_name": supplier.name,
                "is_active": supplier.is_active,
                "pricing": SupplierPurchasePricingSerializer(pricings, many=True).data,
                "available_mrps": [str(m) for m in catalogue_mrps],
            }
        )

    def post(self, request, pk):
        from django.shortcuts import get_object_or_404
        supplier = get_object_or_404(Supplier, pk=pk)
        if not supplier.is_active:
            raise ValidationError({"supplier": ["Cannot configure pricing for an inactive supplier."]})

        data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data or {})
        data["supplier"] = supplier.id

        mrp = data.get("mrp")
        rate_per_piece = data.get("rate_per_piece")
        if mrp is None:
            raise ValidationError({"mrp": ["MRP is required."]})
        if rate_per_piece is None:
            raise ValidationError({"rate_per_piece": ["Rate per piece is required."]})

        try:
            mrp_dec = Decimal(str(mrp))
        except (ValueError, TypeError, InvalidOperation):
            raise ValidationError({"mrp": ["Invalid MRP decimal format."]})

        existing = supplier.purchase_pricings.filter(mrp=mrp_dec).first()
        if existing:
            serializer = SupplierPurchasePricingSerializer(
                existing, data=data, partial=True
            )
            serializer.is_valid(raise_exception=True)
            instance = serializer.save()
            _audit(
                request,
                "supplier_purchase_pricing_updated",
                "SupplierPurchasePricing",
                instance.pk,
            )
            return Response(serializer.data, status=status.HTTP_200_OK)

        serializer = SupplierPurchasePricingSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        instance = serializer.save()
        _audit(
            request,
            "supplier_purchase_pricing_created",
            "SupplierPurchasePricing",
            instance.pk,
        )
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class SupplierPurchasePricingDetailView(generics.RetrieveUpdateDestroyAPIView):
    """Retrieve, update, or remove a specific supplier purchase pricing record."""

    queryset = SupplierPurchasePricing.objects.all()
    serializer_class = SupplierPurchasePricingSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_object(self):
        from django.shortcuts import get_object_or_404
        if "supplier_pk" in self.kwargs:
            return get_object_or_404(
                SupplierPurchasePricing,
                pk=self.kwargs["pk"],
                supplier_id=self.kwargs["supplier_pk"],
            )
        return super().get_object()

    def perform_update(self, serializer):
        instance = serializer.save()
        _audit(
            self.request,
            "supplier_purchase_pricing_updated",
            "SupplierPurchasePricing",
            instance.pk,
        )

    def perform_destroy(self, instance):
        _audit(
            self.request,
            "supplier_purchase_pricing_deleted",
            "SupplierPurchasePricing",
            instance.pk,
        )
        instance.delete()


class SupplierPurchasePricingLookupView(APIView):
    """Quick lookup of a supplier's configured purchase rate for an MRP."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        from django.shortcuts import get_object_or_404
        supplier = get_object_or_404(Supplier, pk=pk)
        if not supplier.is_active:
            return Response(
                {"configured": False, "mrp": None, "rate_per_piece": None, "supplier_active": False},
                status=status.HTTP_200_OK,
            )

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

        pricing = supplier.purchase_pricings.filter(
            mrp=mrp_dec, is_active=True
        ).first()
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


class WarehouseListCreateView(generics.ListCreateAPIView):
    serializer_class = WarehouseSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        qs = Warehouse.objects.all().order_by("name")
        is_active = self.request.query_params.get("is_active")
        if is_active is not None:
            if is_active.lower() in ("true", "1"):
                qs = qs.filter(is_active=True)
            elif is_active.lower() in ("false", "0"):
                qs = qs.filter(is_active=False)
        search = (self.request.query_params.get("search") or "").strip()
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(code__icontains=search))
        return qs

    def perform_create(self, serializer):
        warehouse = serializer.save()
        _audit(self.request, "warehouse_created", "Warehouse", warehouse.pk)


class WarehouseDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = Warehouse.objects.all()
    serializer_class = WarehouseSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def perform_update(self, serializer):
        was_active = serializer.instance.is_active
        warehouse = serializer.save()
        if was_active and not warehouse.is_active:
            _audit(self.request, "warehouse_deactivated", "Warehouse", warehouse.pk)
        elif not was_active and warehouse.is_active:
            _audit(self.request, "warehouse_activated", "Warehouse", warehouse.pk)
        else:
            _audit(self.request, "warehouse_updated", "Warehouse", warehouse.pk)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        has_balances = instance.inventory_balances.filter(quantity_on_hand__gt=0).exists()
        has_ledger = instance.stock_entries.exists()
        has_purchases = instance.purchase_invoices.exists()
        has_adjustments = instance.stock_adjustments.exists()
        has_opening_stocks = instance.opening_stocks.exists()

        if has_balances or has_ledger or has_purchases or has_adjustments or has_opening_stocks:
            instance.is_active = False
            instance.save(update_fields=["is_active"])
            _audit(self.request, "warehouse_archived", "Warehouse", instance.pk)
            return Response(
                {"status": "archived", "detail": f"Warehouse '{instance.name}' was deactivated because it has historical transactions."},
                status=status.HTTP_200_OK,
            )
        _audit(self.request, "warehouse_deleted", "Warehouse", instance.pk)
        instance.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class StockLedgerListCreateView(generics.ListAPIView):
    serializer_class = StockLedgerSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_queryset(self):
        queryset = (
            StockLedger.objects.select_related(
                "product", "product__catalogue_category", "warehouse", "created_by"
            )
            .all()
            .order_by("-created_at")
        )
        params = self.request.query_params or {}

        product = (params.get("product") or "").strip()
        if product:
            if not product.isdigit():
                raise ValidationError({"product": ["Product must be a numeric id."]})
            queryset = queryset.filter(product_id=int(product))

        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError(
                    {"warehouse": ["Warehouse must be a numeric id."]}
                )
            queryset = queryset.filter(warehouse_id=int(warehouse))

        movement_type = (params.get("movement_type") or "").strip()
        if movement_type:
            valid_types = {choice[0] for choice in StockLedger.MOVEMENT_CHOICES}
            if movement_type not in valid_types:
                raise ValidationError(
                    {
                        "movement_type": [
                            f"Must be one of: {', '.join(sorted(valid_types))}."
                        ]
                    }
                )
            queryset = queryset.filter(movement_type=movement_type)

        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError(
                        {name: ["Dates must use YYYY-MM-DD format."]}
                    )
        if from_date:
            queryset = queryset.filter(created_at__date__gte=from_date)
        if to_date:
            queryset = queryset.filter(created_at__date__lte=to_date)

        reference = (params.get("reference") or "").strip()
        if reference:
            queryset = queryset.filter(reference__icontains=reference)

        return queryset


class StockLedgerDetailView(generics.RetrieveAPIView):
    queryset = StockLedger.objects.select_related(
        "product", "product__catalogue_category", "warehouse", "created_by"
    ).all()
    serializer_class = StockLedgerSerializer
    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]


class InventoryBalanceListView(generics.ListAPIView):
    serializer_class = InventoryBalanceSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        queryset = (
            InventoryBalance.objects.select_related(
                "product", "product__catalogue_category", "warehouse"
            )
            .prefetch_related(
                "product__attribute_values__attribute_definition",
                "product__attribute_values__value_choice",
            )
            .all()
            .order_by("warehouse__code", "product__name")
        )
        params = self.request.query_params or {}

        product = (params.get("product") or "").strip()
        if product:
            if not product.isdigit():
                raise ValidationError({"product": ["Product must be a numeric id."]})
            queryset = queryset.filter(product_id=int(product))

        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError(
                    {"warehouse": ["Warehouse must be a numeric id."]}
                )
            queryset = queryset.filter(warehouse_id=int(warehouse))

        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(product__name__icontains=search)
                | Q(product__sku__icontains=search)
            )

        return queryset


def _purchase_request_hash(request):
    return hashlib.sha256(
        json.dumps(request.data, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


class PurchaseInvoiceListCreateView(generics.ListCreateAPIView):
    """Admin-only purchase list with server-side filters; create honours
    Idempotency-Key and can post inline via {"post": true}."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get_serializer_class(self):
        if self.request.method == "POST":
            return PurchaseInvoiceCreateSerializer
        return PurchaseInvoiceSerializer

    def get_queryset(self):
        queryset = (
            PurchaseInvoice.objects.select_related("supplier", "warehouse", "created_by")
            .prefetch_related("line_items__product")
            .all()
            .order_by("-created_at")
        )
        params = self.request.query_params or {}
        supplier = (params.get("supplier") or "").strip()
        if supplier:
            if not supplier.isdigit():
                raise ValidationError({"supplier": ["Supplier must be a numeric id."]})
            queryset = queryset.filter(supplier_id=int(supplier))
        state = (params.get("state") or "").strip()
        if state:
            if state not in {choice[0] for choice in PurchaseInvoice.STATE_CHOICES}:
                raise ValidationError(
                    {"state": ["state must be one of DRAFT, POSTED, CANCELLED."]}
                )
            queryset = queryset.filter(state=state)
        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError({"warehouse": ["Warehouse must be a numeric id."]})
            queryset = queryset.filter(warehouse_id=int(warehouse))
        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError(
                        {name: ["Dates must use YYYY-MM-DD format."]}
                    )
        if from_date:
            queryset = queryset.filter(invoice_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(invoice_date__lte=to_date)
        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(purchase_number__icontains=search)
                | Q(supplier_invoice_no__icontains=search)
                | Q(supplier__name__icontains=search)
                | Q(notes__icontains=search)
            )
        return queryset

    def create(self, request, *args, **kwargs):
        idempotency_key = request.headers.get("Idempotency-Key")
        request_hash = _purchase_request_hash(request)
        post_flag = bool(request.data.get("post") if isinstance(request.data, dict) else False)

        if idempotency_key:
            existing = (
                PurchaseIdempotencyKey.objects.select_related("purchase")
                .filter(key=idempotency_key)
                .first()
            )
            if existing:
                if existing.request_hash != request_hash:
                    return Response(
                        {"detail": "Idempotency-Key was already used with a different request."},
                        status=status.HTTP_409_CONFLICT,
                    )
                return Response(
                    PurchaseInvoiceDetailSerializer(existing.purchase).data,
                    status=status.HTTP_200_OK,
                )

        serializer_context = {"request": request, "post_purchase": post_flag}
        try:
            with transaction.atomic():
                serializer = self.get_serializer(
                    data=request.data, context=serializer_context
                )
                serializer.is_valid(raise_exception=True)
                purchase = serializer.save()
                if idempotency_key:
                    PurchaseIdempotencyKey.objects.create(
                        key=idempotency_key,
                        request_hash=request_hash,
                        purchase=purchase,
                    )
        except IntegrityError:
            existing = (
                PurchaseIdempotencyKey.objects.select_related("purchase")
                .filter(key=idempotency_key)
                .first()
            )
            if existing is None:
                raise
            if existing.request_hash != request_hash:
                return Response(
                    {"detail": "Idempotency-Key was already used with a different request."},
                    status=status.HTTP_409_CONFLICT,
                )
            return Response(
                PurchaseInvoiceDetailSerializer(existing.purchase).data,
                status=status.HTTP_200_OK,
            )

        output = PurchaseInvoiceDetailSerializer(purchase).data
        headers = self.get_success_headers(output)
        return Response(output, status=status.HTTP_201_CREATED, headers=headers)


class PurchaseInvoiceDetailView(generics.RetrieveUpdateDestroyAPIView):
    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get_serializer_class(self):
        if self.request.method in {"PATCH", "PUT"}:
            return PurchaseInvoiceUpdateSerializer
        return PurchaseInvoiceDetailSerializer

    def get_queryset(self):
        return PurchaseInvoice.objects.select_related(
            "supplier", "warehouse", "created_by"
        ).prefetch_related("line_items__product")

    def destroy(self, request, *args, **kwargs):
        purchase = self.get_object()
        delete_purchase(purchase_id=purchase.pk)
        return Response(status=status.HTTP_204_NO_CONTENT)


class PurchaseInvoicePostView(APIView):
    """Post a draft purchase: receive stock, update WAC, write the ledger."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def post(self, request, pk):
        purchase = post_purchase(purchase_id=pk, posted_by=request.user)
        return Response(PurchaseInvoiceDetailSerializer(purchase).data)


class PurchaseInvoiceCancelView(APIView):
    """Cancel a posted purchase with compensating reversal movements."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def post(self, request, pk):
        reason = (request.data.get("reason", "") or "").strip()
        if not reason:
            return Response(
                {"reason": "A cancellation reason is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        purchase = cancel_purchase(
            purchase_id=pk, cancelled_by=request.user, reason=reason
        )
        return Response(PurchaseInvoiceDetailSerializer(purchase).data)


class PurchaseInvoiceNextNumberView(APIView):
    """Preview the next PI number for the UI (never reserves it)."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get(self, request):
        from .purchase_numbering import peek_next_number

        for_date = request.query_params.get("date")
        try:
            target = date.fromisoformat(for_date) if for_date else None
        except ValueError:
            return Response(
                {"date": "Dates must use YYYY-MM-DD format."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"next_number": peek_next_number(target)})


def _adjustment_request_hash(request):
    raw = json.dumps(request.data or {}, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class StockAdjustmentListCreateView(generics.ListCreateAPIView):
    """List stock adjustments with server-side filters (Staff/Admin).
    Create adjustment (Admin only) with Idempotency-Key support."""

    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_serializer_class(self):
        if self.request.method == "POST":
            return StockAdjustmentCreateSerializer
        return StockAdjustmentSerializer

    def get_queryset(self):
        queryset = (
            StockAdjustment.objects.select_related(
                "product", "warehouse", "created_by"
            )
            .all()
            .order_by("-created_at")
        )
        params = self.request.query_params or {}

        adj_type = (params.get("type") or params.get("adjustment_type") or "").strip()
        if adj_type:
            if adj_type not in {
                StockAdjustment.ADJUSTMENT_TYPE_IN,
                StockAdjustment.ADJUSTMENT_TYPE_OUT,
            }:
                raise ValidationError(
                    {"type": ["type must be STOCK_ADJUSTMENT_IN or STOCK_ADJUSTMENT_OUT."]}
                )
            queryset = queryset.filter(adjustment_type=adj_type)

        product = (params.get("product") or "").strip()
        if product:
            if not product.isdigit():
                raise ValidationError({"product": ["Product must be a numeric id."]})
            queryset = queryset.filter(product_id=int(product))

        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError({"warehouse": ["Warehouse must be a numeric id."]})
            queryset = queryset.filter(warehouse_id=int(warehouse))

        reason = (params.get("reason") or "").strip()
        if reason:
            queryset = queryset.filter(reason=reason)

        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: ["Dates must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(effective_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(effective_date__lte=to_date)

        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(adjustment_number__icontains=search)
                | Q(product__name__icontains=search)
                | Q(product__sku__icontains=search)
                | Q(reason__icontains=search)
                | Q(note__icontains=search)
            )
        return queryset

    def create(self, request, *args, **kwargs):
        idempotency_key = request.headers.get("Idempotency-Key")
        request_hash = _adjustment_request_hash(request)

        if idempotency_key:
            existing = (
                StockAdjustmentIdempotencyKey.objects.select_related(
                    "adjustment", "adjustment__product", "adjustment__warehouse", "adjustment__created_by"
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing:
                if existing.request_hash != request_hash:
                    return Response(
                        {"detail": "Idempotency-Key was already used with a different request."},
                        status=status.HTTP_409_CONFLICT,
                    )
                return Response(
                    StockAdjustmentSerializer(existing.adjustment).data,
                    status=status.HTTP_200_OK,
                )

        serializer_context = {
            "request": request,
            "idempotency_key": idempotency_key,
            "request_hash": request_hash,
        }
        try:
            serializer = self.get_serializer(data=request.data, context=serializer_context)
            serializer.is_valid(raise_exception=True)
            adjustment = serializer.save()
            return Response(
                StockAdjustmentSerializer(adjustment).data,
                status=status.HTTP_201_CREATED,
            )
        except IntegrityError:
            existing = (
                StockAdjustmentIdempotencyKey.objects.select_related(
                    "adjustment", "adjustment__product", "adjustment__warehouse", "adjustment__created_by"
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing is None:
                raise
            if existing.request_hash != request_hash:
                return Response(
                    {"detail": "Idempotency-Key was already used with a different request."},
                    status=status.HTTP_409_CONFLICT,
                )
            return Response(
                StockAdjustmentSerializer(existing.adjustment).data,
                status=status.HTTP_200_OK,
            )


class StockAdjustmentDetailView(generics.RetrieveAPIView):
    """Retrieve a single stock adjustment (read-only, immutable)."""

    permission_classes = [permissions.IsAuthenticated]
    queryset = StockAdjustment.objects.select_related(
        "product", "warehouse", "created_by"
    ).all()
    serializer_class = StockAdjustmentSerializer


class StockAdjustmentNextNumberView(APIView):
    """Preview next adjustment number for the UI hint."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get(self, request):
        from .adjustment_numbering import peek_next_adjustment_number

        for_date = request.query_params.get("date")
        try:
            target = date.fromisoformat(for_date) if for_date else None
        except ValueError:
            return Response(
                {"date": "Dates must use YYYY-MM-DD format."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"next_number": peek_next_adjustment_number(target)})


def _opening_stock_request_hash(request):
    raw = json.dumps(request.data or {}, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class OpeningStockListCreateView(generics.ListCreateAPIView):
    """List opening stock records (Staff/Admin).
    Create opening stock record (Admin only) with Idempotency-Key support."""

    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_serializer_class(self):
        if self.request.method == "POST":
            return OpeningStockCreateSerializer
        return OpeningStockSerializer

    def get_queryset(self):
        queryset = (
            OpeningStock.objects.select_related(
                "product", "warehouse", "created_by"
            )
            .all()
            .order_by("-created_at")
        )
        params = self.request.query_params or {}

        product = (params.get("product") or "").strip()
        if product:
            if not product.isdigit():
                raise ValidationError({"product": ["Product must be a numeric id."]})
            queryset = queryset.filter(product_id=int(product))

        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError({"warehouse": ["Warehouse must be a numeric id."]})
            queryset = queryset.filter(warehouse_id=int(warehouse))

        reason = (params.get("reason") or "").strip()
        if reason:
            queryset = queryset.filter(reason=reason)

        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: ["Dates must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(effective_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(effective_date__lte=to_date)

        search = (params.get("search") or "").strip()
        if search:
            queryset = queryset.filter(
                Q(opening_stock_number__icontains=search)
                | Q(product__name__icontains=search)
                | Q(product__sku__icontains=search)
                | Q(reason__icontains=search)
                | Q(note__icontains=search)
            )
        return queryset

    def create(self, request, *args, **kwargs):
        idempotency_key = request.headers.get("Idempotency-Key")
        request_hash = _opening_stock_request_hash(request)

        if idempotency_key:
            existing = (
                OpeningStockIdempotencyKey.objects.select_related(
                    "opening_stock", "opening_stock__product", "opening_stock__warehouse", "opening_stock__created_by"
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing:
                if existing.request_hash != request_hash:
                    return Response(
                        {"detail": "Idempotency-Key was already used with a different request."},
                        status=status.HTTP_409_CONFLICT,
                    )
                return Response(
                    OpeningStockSerializer(existing.opening_stock).data,
                    status=status.HTTP_200_OK,
                )

        serializer_context = {
            "request": request,
            "idempotency_key": idempotency_key,
            "request_hash": request_hash,
        }
        try:
            serializer = self.get_serializer(data=request.data, context=serializer_context)
            serializer.is_valid(raise_exception=True)
            opening_stock = serializer.save()
            return Response(
                OpeningStockSerializer(opening_stock).data,
                status=status.HTTP_201_CREATED,
            )
        except IntegrityError:
            existing = (
                OpeningStockIdempotencyKey.objects.select_related(
                    "opening_stock", "opening_stock__product", "opening_stock__warehouse", "opening_stock__created_by"
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing is None:
                raise
            if existing.request_hash != request_hash:
                return Response(
                    {"detail": "Idempotency-Key was already used with a different request."},
                    status=status.HTTP_409_CONFLICT,
                )
            return Response(
                OpeningStockSerializer(existing.opening_stock).data,
                status=status.HTTP_200_OK,
            )


class OpeningStockDetailView(generics.RetrieveAPIView):
    """Retrieve a single opening stock record (read-only, immutable)."""

    permission_classes = [permissions.IsAuthenticated]
    queryset = OpeningStock.objects.select_related(
        "product", "warehouse", "created_by"
    ).all()
    serializer_class = OpeningStockSerializer


class OpeningStockNextNumberView(APIView):
    """Preview next opening stock number for the UI hint."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get(self, request):
        from .opening_stock_numbering import peek_next_opening_stock_number

        for_date = request.query_params.get("date")
        try:
            target = date.fromisoformat(for_date) if for_date else None
        except ValueError:
            return Response(
                {"date": "Dates must use YYYY-MM-DD format."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"next_number": peek_next_opening_stock_number(target)})


class OpeningStockPreviewView(APIView):
    """Backend-authoritative preview of base quantity and opening value."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from .opening_stock_services import validate_opening_stock_payload
        from .services import get_default_warehouse

        data = request.data or {}
        product_id = data.get("product")
        warehouse_id = data.get("warehouse")
        quantity = data.get("quantity")
        unit = data.get("unit") or OpeningStock.UNIT_PIECE
        conversion_factor = data.get("conversion_factor")
        cost_per_piece = data.get("cost_per_piece")
        reason = data.get("reason") or "Preview"
        note = data.get("note") or ""
        effective_date = data.get("effective_date") or date.today().isoformat()

        if not product_id:
            raise ValidationError({"product": ["Product is required."]})
        try:
            product = Product.objects.get(pk=product_id)
        except Product.DoesNotExist:
            raise ValidationError({"product": ["Product not found."]})

        if warehouse_id:
            try:
                warehouse = Warehouse.objects.get(pk=warehouse_id)
            except Warehouse.DoesNotExist:
                raise ValidationError({"warehouse": ["Warehouse not found."]})
        else:
            warehouse = get_default_warehouse()

        if quantity is None:
            raise ValidationError({"quantity": ["Quantity is required."]})
        if cost_per_piece is None:
            raise ValidationError({"cost_per_piece": ["Cost per piece is required."]})

        try:
            qty_dec = Decimal(str(quantity))
            cost_dec = Decimal(str(cost_per_piece))
            cf_dec = Decimal(str(conversion_factor)) if conversion_factor is not None else None
            eff_dt = date.fromisoformat(str(effective_date))
        except (InvalidOperation, ValueError, TypeError) as exc:
            raise ValidationError({"detail": f"Invalid numeric or date format: {exc}"})

        validated = validate_opening_stock_payload(
            product=product,
            warehouse=warehouse,
            quantity=qty_dec,
            unit=unit,
            conversion_factor=cf_dec,
            cost_per_piece=cost_dec,
            reason=reason,
            note=note,
            effective_date=eff_dt,
        )
        return Response({
            "product_id": product.pk,
            "product_name": product.name,
            "warehouse_id": warehouse.pk,
            "warehouse_name": warehouse.name,
            "base_quantity": str(validated["base_quantity"]),
            "cost_per_piece": str(validated["cost_per_piece"]),
            "opening_value": str(validated["opening_value"]),
            "conversion_factor": str(validated["conversion_factor"]),
            "unit": validated["unit"],
        })


def _transfer_request_hash(request):
    raw = json.dumps(request.data or {}, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class WarehouseTransferListCreateView(generics.ListCreateAPIView):
    """List warehouse transfers (Staff/Admin).
    Create warehouse transfer (Admin only) with Idempotency-Key support."""

    permission_classes = [permissions.IsAuthenticated, IsAdminOrReadOnly]

    def get_serializer_class(self):
        if self.request.method == "POST":
            return WarehouseTransferCreateSerializer
        return WarehouseTransferSerializer

    def get_queryset(self):
        queryset = (
            WarehouseTransfer.objects.select_related(
                "source_warehouse", "destination_warehouse", "created_by"
            )
            .prefetch_related("line_items__product")
            .all()
            .order_by("-created_at")
        )
        params = self.request.query_params or {}

        product = (params.get("product") or "").strip()
        if product:
            if not product.isdigit():
                raise ValidationError({"product": ["Product must be a numeric id."]})
            # A transfer matches when any of its lines moves this product.
            queryset = queryset.filter(
                pk__in=WarehouseTransferLineItem.objects.filter(product_id=int(product)).values("transfer_id")
            )

        source_wh = (params.get("source_warehouse") or "").strip()
        if source_wh:
            if not source_wh.isdigit():
                raise ValidationError({"source_warehouse": ["Source warehouse must be a numeric id."]})
            queryset = queryset.filter(source_warehouse_id=int(source_wh))

        dest_wh = (params.get("destination_warehouse") or "").strip()
        if dest_wh:
            if not dest_wh.isdigit():
                raise ValidationError({"destination_warehouse": ["Destination warehouse must be a numeric id."]})
            queryset = queryset.filter(destination_warehouse_id=int(dest_wh))

        warehouse = (params.get("warehouse") or "").strip()
        if warehouse:
            if not warehouse.isdigit():
                raise ValidationError({"warehouse": ["Warehouse must be a numeric id."]})
            wh_id = int(warehouse)
            queryset = queryset.filter(Q(source_warehouse_id=wh_id) | Q(destination_warehouse_id=wh_id))

        reason = (params.get("reason") or "").strip()
        if reason:
            queryset = queryset.filter(reason=reason)

        from_date = (params.get("from") or "").strip()
        to_date = (params.get("to") or "").strip()
        for name, raw in (("from", from_date), ("to", to_date)):
            if raw:
                try:
                    date.fromisoformat(raw)
                except ValueError:
                    raise ValidationError({name: ["Dates must use YYYY-MM-DD format."]})
        if from_date:
            queryset = queryset.filter(effective_date__gte=from_date)
        if to_date:
            queryset = queryset.filter(effective_date__lte=to_date)

        search = (params.get("search") or "").strip()
        if search:
            line_match = WarehouseTransferLineItem.objects.filter(
                Q(product__name__icontains=search) | Q(product__sku__icontains=search)
            ).values("transfer_id")
            queryset = queryset.filter(
                Q(transfer_number__icontains=search)
                | Q(pk__in=line_match)
                | Q(source_warehouse__name__icontains=search)
                | Q(destination_warehouse__name__icontains=search)
                | Q(reason__icontains=search)
                | Q(note__icontains=search)
            )
        return queryset

    def create(self, request, *args, **kwargs):
        idempotency_key = request.headers.get("Idempotency-Key")
        request_hash = _transfer_request_hash(request)

        if idempotency_key:
            existing = (
                WarehouseTransferIdempotencyKey.objects.select_related(
                    "transfer",
                    "transfer__source_warehouse",
                    "transfer__destination_warehouse",
                    "transfer__created_by",
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing:
                if existing.request_hash != request_hash:
                    return Response(
                        {"detail": "Idempotency-Key was already used with a different request."},
                        status=status.HTTP_409_CONFLICT,
                    )
                return Response(
                    WarehouseTransferSerializer(existing.transfer).data,
                    status=status.HTTP_200_OK,
                )

        serializer_context = {
            "request": request,
            "idempotency_key": idempotency_key,
            "request_hash": request_hash,
        }
        try:
            serializer = self.get_serializer(data=request.data, context=serializer_context)
            serializer.is_valid(raise_exception=True)
            transfer = serializer.save()
            return Response(
                WarehouseTransferSerializer(transfer).data,
                status=status.HTTP_201_CREATED,
            )
        except IntegrityError:
            existing = (
                WarehouseTransferIdempotencyKey.objects.select_related(
                    "transfer",
                    "transfer__source_warehouse",
                    "transfer__destination_warehouse",
                    "transfer__created_by",
                )
                .filter(key=idempotency_key)
                .first()
            )
            if existing is None:
                raise
            if existing.request_hash != request_hash:
                return Response(
                    {"detail": "Idempotency-Key was already used with a different request."},
                    status=status.HTTP_409_CONFLICT,
                )
            return Response(
                WarehouseTransferSerializer(existing.transfer).data,
                status=status.HTTP_200_OK,
            )


class WarehouseTransferDetailView(generics.RetrieveAPIView):
    """Retrieve a single warehouse transfer (read-only, immutable)."""

    permission_classes = [permissions.IsAuthenticated]
    queryset = (
        WarehouseTransfer.objects.select_related(
            "source_warehouse", "destination_warehouse", "created_by"
        )
        .prefetch_related("line_items__product")
        .all()
    )
    serializer_class = WarehouseTransferSerializer


class WarehouseTransferNextNumberView(APIView):
    """Preview next transfer number for UI hint."""

    permission_classes = [permissions.IsAuthenticated, IsAdminUser]

    def get(self, request):
        from .transfer_numbering import peek_next_transfer_number

        for_date = request.query_params.get("date")
        try:
            target = date.fromisoformat(for_date) if for_date else None
        except ValueError:
            return Response(
                {"date": "Dates must use YYYY-MM-DD format."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"next_number": peek_next_transfer_number(target)})

