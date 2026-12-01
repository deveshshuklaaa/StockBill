from decimal import Decimal, InvalidOperation

from rest_framework import serializers

from .attribute_services import (
    apply_product_attributes,
    assemble_product_attributes,
    validate_and_normalize_attributes,
)
from .models import (
    AttributeChoice,
    AttributeDefinition,
    Category,
    CategoryAttribute,
    InventoryBalance,
    OpeningStock,
    Product,
    PurchaseInvoice,
    PurchaseLineItem,
    StockAdjustment,
    StockLedger,
    Supplier,
    SupplierPurchasePricing,
    TaxRate,
    Warehouse,
    WarehouseTransfer,
    WarehouseTransferLineItem,
)


class CategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Category
        fields = [
            "id",
            "code",
            "name",
            "description",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class TaxRateSerializer(serializers.ModelSerializer):
    class Meta:
        model = TaxRate
        fields = ["id", "name", "rate", "is_active"]


class AttributeChoiceSerializer(serializers.ModelSerializer):
    class Meta:
        model = AttributeChoice
        fields = [
            "id",
            "attribute_definition",
            "value",
            "label",
            "display_order",
        ]
        read_only_fields = ["id"]


class AttributeDefinitionSerializer(serializers.ModelSerializer):
    choices = AttributeChoiceSerializer(many=True, read_only=True)

    class Meta:
        model = AttributeDefinition
        fields = [
            "id",
            "code",
            "name",
            "data_type",
            "unit",
            "decimal_places",
            "description",
            "is_active",
            "choices",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_decimal_places(self, value):
        if value is not None and value > 6:
            raise serializers.ValidationError("decimal_places cannot exceed 6.")
        return value

    def validate(self, attrs):
        data_type = attrs.get("data_type", getattr(self.instance, "data_type", None))
        if data_type == AttributeDefinition.TYPE_DECIMAL:
            if self.instance is None and attrs.get("decimal_places") is None:
                raise serializers.ValidationError(
                    {
                        "decimal_places": "decimal_places is required for DECIMAL attributes."
                    }
                )
        if (
            attrs.get("decimal_places") is not None
            and data_type != AttributeDefinition.TYPE_DECIMAL
        ):
            raise serializers.ValidationError(
                {"decimal_places": "decimal_places only applies to DECIMAL attributes."}
            )
        return attrs


class CategoryAttributeSerializer(serializers.ModelSerializer):
    category = serializers.PrimaryKeyRelatedField(
        queryset=Category.objects.all(), required=False
    )
    attribute_code = serializers.CharField(
        source="attribute_definition.code", read_only=True
    )
    attribute_name = serializers.CharField(
        source="attribute_definition.name", read_only=True
    )
    data_type = serializers.CharField(
        source="attribute_definition.data_type", read_only=True
    )
    unit = serializers.CharField(source="attribute_definition.unit", read_only=True)
    choices = serializers.SerializerMethodField()

    class Meta:
        model = CategoryAttribute
        fields = [
            "id",
            "category",
            "attribute_definition",
            "attribute_code",
            "attribute_name",
            "data_type",
            "unit",
            "is_required",
            "is_filterable",
            "is_invoice_visible",
            "display_order",
            "choices",
        ]
        read_only_fields = [
            "id",
            "attribute_code",
            "attribute_name",
            "data_type",
            "unit",
            "choices",
        ]

    def get_choices(self, obj):
        if obj.attribute_definition.data_type == AttributeDefinition.TYPE_CHOICE:
            return [
                {"value": c.value, "label": c.label}
                for c in obj.attribute_definition.choices.all()
            ]
        return []


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = [
            "id",
            "name",
            "contact_info",
            "gstin",
            "address",
            "state",
            "state_code",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]

    def validate_gstin(self, value):
        import re

        value = (value or "").strip().upper()
        if not value:
            return value
        if not re.match(Supplier.GSTIN_PATTERN, value):
            raise serializers.ValidationError(
                "GSTIN must be a valid 15-character GST identification number."
            )
        return value

    def validate_state_code(self, value):
        value = (value or "").strip()
        if value and not value.isdigit():
            raise serializers.ValidationError(
                "State code must be numeric, e.g. 27 for Maharashtra."
            )
        return value


class SupplierPurchasePricingSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)

    class Meta:
        model = SupplierPurchasePricing
        fields = [
            "id",
            "supplier",
            "supplier_name",
            "mrp",
            "rate_per_piece",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "supplier_name",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {
            "supplier": {"required": False},
            "mrp": {"required": False},
        }

    def validate_mrp(self, value):
        if value is None or Decimal(str(value)) <= Decimal("0.00"):
            raise serializers.ValidationError("MRP must be greater than 0.")
        return value

    def validate_rate_per_piece(self, value):
        if value is None or Decimal(str(value)) <= Decimal("0.00"):
            raise serializers.ValidationError("Rate per piece must be greater than 0.")
        return value

    def validate_supplier(self, value):
        if value and not value.is_active:
            raise serializers.ValidationError("Cannot configure pricing for an inactive supplier.")
        return value

    def validate(self, attrs):
        supplier = attrs.get("supplier") or getattr(self.instance, "supplier", None)
        mrp = attrs.get("mrp") or getattr(self.instance, "mrp", None)
        if supplier and not supplier.is_active:
            raise serializers.ValidationError({"supplier": ["Cannot configure pricing for an inactive supplier."]})
        if supplier and mrp is not None:
            qs = SupplierPurchasePricing.objects.filter(supplier=supplier, mrp=mrp)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError(
                    {"mrp": [f"Pricing for MRP ₹{mrp} already exists for this supplier."]}
                )
        return attrs


class WarehouseSerializer(serializers.ModelSerializer):
    class Meta:
        model = Warehouse
        fields = [
            "id",
            "name",
            "code",
            "address",
            "state",
            "state_code",
            "is_active",
            "is_sellable",
            "created_at",
            "updated_at",
        ]
        # is_sellable is fixed by migration (False only for Damaged /
        # Quarantine): flipping it on a stocked warehouse would leave every
        # Product.current_stock cache stale.
        read_only_fields = ["id", "is_sellable", "created_at", "updated_at"]

    def validate_name(self, value):
        if not value or not str(value).strip():
            raise serializers.ValidationError("Warehouse name is required.")
        return str(value).strip()

    def validate_code(self, value):
        if not value or not str(value).strip():
            raise serializers.ValidationError("Warehouse code is required.")
        code = str(value).strip().upper()
        qs = Warehouse.objects.filter(code__iexact=code)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError(f"Warehouse with code '{code}' already exists.")
        return code

    def validate_state_code(self, value):
        val = (value or "").strip()
        if val and (not val.isdigit() or len(val) != 2):
            raise serializers.ValidationError("State code must be a 2-digit numeric code, e.g. 27 for Maharashtra.")
        return val


class ProductSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    tax = serializers.PrimaryKeyRelatedField(
        queryset=TaxRate.objects.all(), allow_null=True, required=False
    )
    tax_rate = serializers.DecimalField(
        source="tax.rate",
        read_only=True,
        max_digits=5,
        decimal_places=2,
        allow_null=True,
    )
    catalogue_category = serializers.PrimaryKeyRelatedField(
        queryset=Category.objects.all(), allow_null=True, required=False
    )
    category_name = serializers.CharField(
        source="catalogue_category.name", read_only=True
    )
    attributes = serializers.DictField(
        child=serializers.JSONField(), required=False, write_only=True
    )
    units_per_master_box = serializers.IntegerField(
        required=False, allow_null=True, min_value=1
    )

    class Meta:
        model = Product
        fields = [
            "id",
            "name",
            "base_unit",
            "category",
            "brand",
            "unit_type",
            "unit_conversion_factor",
            "sku",
            "mrp",
            "tax",
            "tax_rate",
            "hsn_sac",
            "is_tax_applicable",
            "current_stock",
            "low_stock_threshold",
            "is_active",
            "supplier",
            "supplier_name",
            "catalogue_category",
            "category_name",
            "attributes",
            "units_per_master_box",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "supplier_name",
            "tax_rate",
            "category_name",
        ]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["attributes"] = assemble_product_attributes(instance)
        data["units_per_master_box"] = instance.units_per_master_box
        return data

    def validate(self, attrs):
        category = attrs.get(
            "catalogue_category", getattr(self.instance, "catalogue_category", None)
        )
        if category is not None and not category.is_active:
            raise serializers.ValidationError(
                {
                    "catalogue_category": [
                        "Inactive categories cannot be assigned to products."
                    ]
                }
            )
        units_box = attrs.pop("units_per_master_box", ...)
        submitted = attrs.pop("attributes", None)
        if units_box is not ...:
            if submitted is None:
                submitted = {}
            if units_box is not None:
                submitted["units_per_master_box"] = units_box
            elif self.instance is not None:
                master_box_def = AttributeDefinition.objects.filter(code="units_per_master_box").first()
                if master_box_def:
                    self._clear_master_box_def = master_box_def

        partial = getattr(self, "partial", False)
        if submitted is not None:
            current = self.instance
            merged = submitted
            if partial and current is not None and category is not None:
                # PATCH merges: omitted attribute codes keep their stored values,
                # restricted to attributes assigned to the product's category.
                stored = assemble_product_attributes(current)
                assigned_codes = set(
                    CategoryAttribute.objects.filter(
                        category=category, attribute_definition__is_active=True
                    ).values_list("attribute_definition__code", flat=True)
                )
                merged = {
                    code: value
                    for code, value in {**stored, **submitted}.items()
                    if code in assigned_codes or (code == "units_per_master_box" and "units_per_master_box" in submitted)
                }
            self._validated_attributes = validate_and_normalize_attributes(
                category, merged, current_product=current
            )
            self._check_duplicate_variant(category)
        else:
            self._validated_attributes = None
        return attrs

    def _check_duplicate_variant(self, category):
        """Reject exact catalogue-variant duplicates.

        A duplicate is the same name + category + MRP + full attribute-value set.
        Any difference in weight, M.Box, MRP, or other attributes keeps the rows
        separate as distinct sellable variants.
        """
        name = self.initial_data.get("name")
        if not name:
            return
        incoming = {
            definition.code: typed for definition, typed in self._validated_attributes
        }
        mrp = self.initial_data.get("mrp")
        candidates = Product.objects.filter(
            name__iexact=name, catalogue_category=category
        ).exclude(pk=getattr(self.instance, "pk", None))
        for candidate in candidates:
            if mrp is not None and candidate.mrp is not None:
                try:
                    candidate_mrp = Decimal(str(mrp))
                except (InvalidOperation, TypeError, ValueError):
                    candidate_mrp = None
                if candidate_mrp is None or candidate.mrp != candidate_mrp:
                    continue
            elif mrp is not None and candidate.mrp is None:
                continue
            candidate_values = assemble_product_attributes(candidate)
            if candidate_values == incoming:
                raise serializers.ValidationError(
                    {
                        "attributes": [
                            "A product with the same name, MRP, and attribute values already exists."
                        ]
                    }
                )

    def create(self, validated_data):
        validated_attributes = getattr(self, "_validated_attributes", None) or []
        product = Product.objects.create(**validated_data)
        apply_product_attributes(product=product, validated=validated_attributes)
        return product

    def update(self, instance, validated_data):
        validated_attributes = getattr(self, "_validated_attributes", None)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save()
        if validated_attributes is not None:
            apply_product_attributes(product=instance, validated=validated_attributes)
        elif getattr(self, "_clear_master_box_def", None):
            ProductAttributeValue.objects.filter(
                product=instance, attribute_definition=self._clear_master_box_def
            ).delete()
        return instance


class ProductPublicSerializer(serializers.ModelSerializer):
    tax = serializers.DecimalField(
        source="tax.rate",
        read_only=True,
        max_digits=5,
        decimal_places=2,
        allow_null=True,
    )
    tax_rate = serializers.DecimalField(
        source="tax.rate",
        read_only=True,
        max_digits=5,
        decimal_places=2,
        allow_null=True,
    )
    catalogue_category = serializers.PrimaryKeyRelatedField(read_only=True)
    category_name = serializers.CharField(
        source="catalogue_category.name", read_only=True
    )
    attributes = serializers.SerializerMethodField()
    units_per_master_box = serializers.IntegerField(
        read_only=True
    )

    class Meta:
        model = Product
        fields = [
            "id",
            "name",
            "base_unit",
            "category",
            "brand",
            "unit_type",
            "unit_conversion_factor",
            "sku",
            "mrp",
            "tax",
            "tax_rate",
            "hsn_sac",
            "is_tax_applicable",
            "current_stock",
            "low_stock_threshold",
            "is_active",
            "supplier",
            "catalogue_category",
            "category_name",
            "attributes",
            "units_per_master_box",
        ]
        read_only_fields = fields

    def get_attributes(self, obj):
        return assemble_product_attributes(obj)


class StockLedgerSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_sku = serializers.CharField(
        source="product.sku", read_only=True, allow_null=True
    )
    warehouse_name = serializers.CharField(source="warehouse.name", read_only=True)
    created_by_username = serializers.CharField(
        source="created_by.username", read_only=True, allow_null=True
    )

    class Meta:
        model = StockLedger
        fields = [
            "id",
            "product",
            "product_name",
            "product_sku",
            "warehouse",
            "warehouse_name",
            "quantity_change",
            "movement_type",
            "reference",
            "quantity_delta",
            "reference_type",
            "reference_id",
            "unit_cost",
            "reason",
            "created_by",
            "created_by_username",
            "created_at",
        ]
        read_only_fields = [
            "id",
            "created_at",
            "product_name",
            "product_sku",
            "warehouse_name",
            "quantity_delta",
            "created_by",
            "created_by_username",
        ]


class InventoryBalanceSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_sku = serializers.CharField(
        source="product.sku", read_only=True, allow_null=True
    )
    product_mrp = serializers.DecimalField(
        source="product.mrp",
        read_only=True,
        max_digits=12,
        decimal_places=2,
        allow_null=True,
    )
    product_base_unit = serializers.CharField(
        source="product.base_unit", read_only=True
    )
    product_category_name = serializers.CharField(
        source="product.catalogue_category.name", read_only=True, allow_null=True
    )
    product_is_active = serializers.BooleanField(
        source="product.is_active", read_only=True
    )
    product_attributes = serializers.SerializerMethodField()
    warehouse_name = serializers.CharField(source="warehouse.name", read_only=True)

    class Meta:
        model = InventoryBalance
        fields = [
            "id",
            "product",
            "product_name",
            "product_sku",
            "product_mrp",
            "product_base_unit",
            "product_category_name",
            "product_is_active",
            "product_attributes",
            "warehouse",
            "warehouse_name",
            "quantity_on_hand",
            "average_cost",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_product_attributes(self, obj):
        # Matches the products API attribute payload so the same variant
        # identification (net weight, master box size) renders everywhere.
        return assemble_product_attributes(obj.product)


class PurchaseLineItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)

    class Meta:
        model = PurchaseLineItem
        fields = [
            "id",
            "product",
            "product_name",
            "product_name_snapshot",
            "sku_snapshot",
            "hsn_sac_snapshot",
            "base_unit_snapshot",
            "quantity",
            "purchase_unit_name",
            "conversion_factor",
            "base_quantity",
            "rate",
            "discount_amount",
            "tax_rate",
            "cgst_rate",
            "cgst_amount",
            "sgst_rate",
            "sgst_amount",
            "igst_rate",
            "igst_amount",
            "taxable_value",
            "line_total",
            "unit_cost_snapshot",
        ]
        read_only_fields = [
            "id",
            "product_name",
            "product_name_snapshot",
            "sku_snapshot",
            "hsn_sac_snapshot",
            "base_unit_snapshot",
            "base_quantity",
            "tax_rate",
            "cgst_rate",
            "cgst_amount",
            "sgst_rate",
            "sgst_amount",
            "igst_rate",
            "igst_amount",
            "taxable_value",
            "line_total",
            "unit_cost_snapshot",
        ]


class PurchaseLineInputSerializer(serializers.Serializer):
    """Write-side line payload: only transaction-level inputs are accepted."""

    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
    )
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal("0.001"))
    purchase_unit_name = serializers.ChoiceField(
        choices=["piece", "master box"], default="piece"
    )
    conversion_factor = serializers.DecimalField(
        max_digits=12, decimal_places=3, min_value=Decimal("0.001"), default=1
    )
    rate = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True
    )
    discount_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0"), required=False, default=0
    )
    tax_rate = serializers.DecimalField(
        max_digits=5, decimal_places=2, required=False, allow_null=True
    )


class PurchaseInvoiceSerializer(serializers.ModelSerializer):
    line_items = PurchaseLineInputSerializer(many=True, required=False)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    warehouse_name = serializers.CharField(source="warehouse.name", read_only=True)
    supplier_invoice_no = serializers.CharField(
        required=False, allow_blank=True, default=""
    )
    tax_mode = serializers.ChoiceField(
        choices=["exclusive", "inclusive"], default="exclusive"
    )
    invoice_date = serializers.DateField()

    class Meta:
        model = PurchaseInvoice
        fields = [
            "id",
            "supplier",
            "supplier_name",
            "warehouse",
            "warehouse_name",
            "purchase_number",
            "supplier_invoice_no",
            "invoice_date",
            "state",
            "tax_mode",
            "line_items",
            "supplier_name_snapshot",
            "supplier_gstin_snapshot",
            "supplier_state_snapshot",
            "supplier_state_code_snapshot",
            "subtotal",
            "discount_total",
            "taxable_total",
            "cgst_total",
            "sgst_total",
            "igst_total",
            "total_amount",
            "notes",
            "cancellation_reason",
            "cancelled_at",
            "posted_at",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "purchase_number",
            "supplier_name",
            "warehouse_name",
            "state",
            "supplier_name_snapshot",
            "supplier_gstin_snapshot",
            "supplier_state_snapshot",
            "supplier_state_code_snapshot",
            "subtotal",
            "discount_total",
            "taxable_total",
            "cgst_total",
            "sgst_total",
            "igst_total",
            "total_amount",
            "cancellation_reason",
            "cancelled_at",
            "posted_at",
            "created_by",
            "created_at",
            "updated_at",
        ]


class PurchaseInvoiceDetailSerializer(PurchaseInvoiceSerializer):
    """Read-side representation: full lines with snapshots and cost basis."""

    line_items = PurchaseLineItemSerializer(many=True, read_only=True)

    class Meta(PurchaseInvoiceSerializer.Meta):
        fields = PurchaseInvoiceSerializer.Meta.fields + ["line_items"]


class PurchaseInvoiceCreateSerializer(PurchaseInvoiceSerializer):
    """Create-side: lines are required and posting can be requested inline."""

    warehouse = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.filter(is_active=True), required=False, allow_null=True
    )
    line_items = PurchaseLineInputSerializer(many=True, required=True)

    def validate(self, attrs):
        if not attrs.get("line_items"):
            raise serializers.ValidationError(
                {"line_items": "At least one purchase line is required."}
            )
        return attrs

    def create(self, validated_data):
        from .purchase_services import create_purchase

        line_items = validated_data.pop("line_items")
        return create_purchase(
            supplier=validated_data["supplier"],
            warehouse=validated_data.get("warehouse"),
            invoice_date=validated_data["invoice_date"],
            line_items=line_items,
            created_by=self.context["request"].user,
            supplier_invoice_no=validated_data.get("supplier_invoice_no", ""),
            tax_mode=validated_data.get("tax_mode", PurchaseInvoice.TAX_MODE_EXCLUSIVE),
            notes=validated_data.get("notes", ""),
            post=bool(self.context.get("post_purchase", False)),
        )


class PurchaseInvoiceUpdateSerializer(PurchaseInvoiceSerializer):
    """Draft-only update: header fields and full line replacement."""

    line_items = PurchaseLineInputSerializer(many=True, required=False)

    def validate(self, attrs):
        state = getattr(self.instance, "state", None)
        if state is not None and state != PurchaseInvoice.STATE_DRAFT:
            raise serializers.ValidationError(
                {"state": "Only draft purchases can be edited."}
            )
        return attrs

    def update(self, instance, validated_data):
        from .purchase_services import update_purchase

        line_items = validated_data.pop("line_items", None)
        purchase = update_purchase(
            purchase_id=instance.pk,
            updated_by=self.context["request"].user,
            line_items=line_items,
            **validated_data,
        )
        return purchase


class StockAdjustmentSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_sku = serializers.CharField(source="product.sku", read_only=True)
    warehouse_name = serializers.CharField(source="warehouse.name", read_only=True)
    warehouse_code = serializers.CharField(source="warehouse.code", read_only=True)
    created_by_username = serializers.CharField(
        source="created_by.username", read_only=True, default=""
    )

    class Meta:
        model = StockAdjustment
        fields = [
            "id",
            "adjustment_number",
            "product",
            "product_name",
            "product_sku",
            "warehouse",
            "warehouse_name",
            "warehouse_code",
            "adjustment_type",
            "quantity",
            "unit",
            "conversion_factor",
            "base_quantity",
            "cost_per_base_unit_snapshot",
            "adjustment_value",
            "reason",
            "note",
            "effective_date",
            "created_by",
            "created_by_username",
            "created_at",
        ]
        read_only_fields = fields


class StockAdjustmentCreateSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
    )
    warehouse = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.filter(is_active=True), required=False
    )
    adjustment_type = serializers.ChoiceField(
        choices=StockAdjustment.ADJUSTMENT_TYPE_CHOICES
    )
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3)
    unit = serializers.ChoiceField(
        choices=StockAdjustment.UNIT_CHOICES, default=StockAdjustment.UNIT_PIECE
    )
    conversion_factor = serializers.DecimalField(
        max_digits=12, decimal_places=3, required=False, allow_null=True
    )
    cost_per_piece = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )
    reason = serializers.CharField(max_length=100)
    note = serializers.CharField(required=False, allow_blank=True, default="")
    effective_date = serializers.DateField()

    def create(self, validated_data):
        from .adjustment_services import post_stock_adjustment
        from .services import get_default_warehouse

        warehouse = validated_data.get("warehouse") or get_default_warehouse()
        request = self.context.get("request")
        user = getattr(request, "user", None)
        idempotency_key = self.context.get("idempotency_key")
        request_hash = self.context.get("request_hash", "")

        return post_stock_adjustment(
            product=validated_data["product"],
            warehouse=warehouse,
            adjustment_type=validated_data["adjustment_type"],
            quantity=validated_data["quantity"],
            unit=validated_data.get("unit", StockAdjustment.UNIT_PIECE),
            conversion_factor=validated_data.get("conversion_factor"),
            cost_per_piece=validated_data.get("cost_per_piece"),
            reason=validated_data["reason"],
            note=validated_data.get("note", ""),
            effective_date=validated_data["effective_date"],
            created_by=user,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
        )


class OpeningStockSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_sku = serializers.CharField(source="product.sku", read_only=True)
    warehouse_name = serializers.CharField(source="warehouse.name", read_only=True)
    warehouse_code = serializers.CharField(source="warehouse.code", read_only=True)
    created_by_username = serializers.CharField(
        source="created_by.username", read_only=True, default=""
    )

    class Meta:
        model = OpeningStock
        fields = [
            "id",
            "opening_stock_number",
            "product",
            "product_name",
            "product_sku",
            "warehouse",
            "warehouse_name",
            "warehouse_code",
            "quantity",
            "unit",
            "conversion_factor",
            "base_quantity",
            "cost_per_piece",
            "opening_value",
            "reason",
            "note",
            "effective_date",
            "created_by",
            "created_by_username",
            "created_at",
        ]
        read_only_fields = fields


class OpeningStockCreateSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
    )
    warehouse = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.all(), required=False
    )
    quantity = serializers.DecimalField(
        max_digits=12, decimal_places=3, min_value=Decimal("0.001")
    )
    unit = serializers.ChoiceField(
        choices=OpeningStock.UNIT_CHOICES, default=OpeningStock.UNIT_PIECE
    )
    conversion_factor = serializers.DecimalField(
        max_digits=12, decimal_places=3, required=False, allow_null=True
    )
    cost_per_piece = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0.00")
    )
    reason = serializers.CharField(max_length=100)
    note = serializers.CharField(required=False, allow_blank=True, default="")
    effective_date = serializers.DateField()

    def validate(self, attrs):
        from .opening_stock_services import validate_opening_stock_payload
        from .services import get_default_warehouse

        warehouse = attrs.get("warehouse") or get_default_warehouse()
        if not warehouse.is_active:
            raise serializers.ValidationError({"warehouse": "Cannot initialize opening stock for an inactive warehouse."})
        attrs["warehouse"] = warehouse

        validate_opening_stock_payload(
            product=attrs["product"],
            warehouse=warehouse,
            quantity=attrs["quantity"],
            unit=attrs.get("unit", OpeningStock.UNIT_PIECE),
            conversion_factor=attrs.get("conversion_factor"),
            cost_per_piece=attrs["cost_per_piece"],
            reason=attrs["reason"],
            note=attrs.get("note", ""),
            effective_date=attrs["effective_date"],
        )
        return attrs

    def create(self, validated_data):
        from .opening_stock_services import create_opening_stock

        request = self.context.get("request")
        user = getattr(request, "user", None)
        idempotency_key = self.context.get("idempotency_key")
        request_hash = self.context.get("request_hash", "")

        return create_opening_stock(
            product=validated_data["product"],
            warehouse=validated_data["warehouse"],
            quantity=validated_data["quantity"],
            unit=validated_data.get("unit", OpeningStock.UNIT_PIECE),
            conversion_factor=validated_data.get("conversion_factor"),
            cost_per_piece=validated_data["cost_per_piece"],
            reason=validated_data["reason"],
            note=validated_data.get("note", ""),
            effective_date=validated_data["effective_date"],
            created_by=user,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
        )


class WarehouseTransferLineItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_sku = serializers.CharField(source="product.sku", read_only=True)

    class Meta:
        model = WarehouseTransferLineItem
        fields = [
            "id",
            "product",
            "product_name",
            "product_sku",
            "quantity",
            "unit",
            "conversion_factor",
            "base_quantity",
            "unit_cost_snapshot",
            "transfer_value",
        ]
        read_only_fields = fields


class WarehouseTransferSerializer(serializers.ModelSerializer):
    source_warehouse_name = serializers.CharField(source="source_warehouse.name", read_only=True)
    source_warehouse_code = serializers.CharField(source="source_warehouse.code", read_only=True)
    destination_warehouse_name = serializers.CharField(source="destination_warehouse.name", read_only=True)
    destination_warehouse_code = serializers.CharField(source="destination_warehouse.code", read_only=True)
    created_by_username = serializers.CharField(
        source="created_by.username", read_only=True, default=""
    )
    line_items = WarehouseTransferLineItemSerializer(many=True, read_only=True)
    line_count = serializers.SerializerMethodField()
    total_base_quantity = serializers.SerializerMethodField()

    class Meta:
        model = WarehouseTransfer
        fields = [
            "id",
            "transfer_number",
            "source_warehouse",
            "source_warehouse_name",
            "source_warehouse_code",
            "destination_warehouse",
            "destination_warehouse_name",
            "destination_warehouse_code",
            "line_items",
            "line_count",
            "total_base_quantity",
            "transfer_value",
            "reason",
            "note",
            "effective_date",
            "created_by",
            "created_by_username",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    # Both read the prefetched line_items, so a list page costs one extra query.
    def get_line_count(self, obj):
        return len(obj.line_items.all())

    def get_total_base_quantity(self, obj):
        total = sum((line.base_quantity for line in obj.line_items.all()), Decimal("0.000"))
        return str(total.quantize(Decimal("0.001")))


class WarehouseTransferLineInputSerializer(serializers.Serializer):
    # Any product id resolves here; the service rejects inactive ones with a
    # message that names the product.
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.all(),
        error_messages={"does_not_exist": "That product no longer exists."},
    )
    # No min_value: the service words the "greater than zero" error with the product name.
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3)
    unit = serializers.ChoiceField(
        choices=WarehouseTransfer.UNIT_CHOICES, default=WarehouseTransfer.UNIT_PIECE
    )
    conversion_factor = serializers.DecimalField(
        max_digits=12, decimal_places=3, required=False, allow_null=True
    )


class WarehouseTransferCreateSerializer(serializers.Serializer):
    source_warehouse = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.filter(is_active=True)
    )
    destination_warehouse = serializers.PrimaryKeyRelatedField(
        queryset=Warehouse.objects.filter(is_active=True)
    )
    line_items = WarehouseTransferLineInputSerializer(many=True, allow_empty=True)
    reason = serializers.CharField(max_length=100)
    note = serializers.CharField(required=False, allow_blank=True, default="")
    effective_date = serializers.DateField()

    def validate(self, attrs):
        from .transfer_services import validate_transfer_payload

        validate_transfer_payload(
            source_warehouse=attrs["source_warehouse"],
            destination_warehouse=attrs["destination_warehouse"],
            line_items=attrs["line_items"],
            reason=attrs["reason"],
            note=attrs.get("note", ""),
            effective_date=attrs["effective_date"],
        )
        return attrs

    def create(self, validated_data):
        from .transfer_services import post_warehouse_transfer

        request = self.context.get("request")
        user = getattr(request, "user", None)
        idempotency_key = self.context.get("idempotency_key")
        request_hash = self.context.get("request_hash", "")

        return post_warehouse_transfer(
            source_warehouse=validated_data["source_warehouse"],
            destination_warehouse=validated_data["destination_warehouse"],
            line_items=validated_data["line_items"],
            reason=validated_data["reason"],
            note=validated_data.get("note", ""),
            effective_date=validated_data["effective_date"],
            created_by=user,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
        )
