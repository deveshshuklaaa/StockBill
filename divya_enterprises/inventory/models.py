from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone


class Category(models.Model):
    """Catalogue category used to drive dynamic product attributes."""

    code = models.CharField(max_length=50, unique=True)
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name_plural = "categories"
        ordering = ["name"]

    def __str__(self):
        return self.name


class AttributeDefinition(models.Model):
    """Strongly typed catalogue attribute; values stored per product in typed columns."""

    TYPE_TEXT = "TEXT"
    TYPE_INTEGER = "INTEGER"
    TYPE_DECIMAL = "DECIMAL"
    TYPE_BOOLEAN = "BOOLEAN"
    TYPE_CHOICE = "CHOICE"
    TYPE_DATE = "DATE"
    DATA_TYPE_CHOICES = [
        (TYPE_TEXT, "Text"),
        (TYPE_INTEGER, "Integer"),
        (TYPE_DECIMAL, "Decimal"),
        (TYPE_BOOLEAN, "Boolean"),
        (TYPE_CHOICE, "Choice"),
        (TYPE_DATE, "Date"),
    ]

    code = models.CharField(max_length=50, unique=True)
    name = models.CharField(max_length=100)
    data_type = models.CharField(max_length=10, choices=DATA_TYPE_CHOICES)
    unit = models.CharField(
        max_length=20, blank=True, help_text="Presentation metadata, e.g. kg, ml, mm."
    )
    decimal_places = models.PositiveSmallIntegerField(null=True, blank=True)
    description = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if self.pk is not None:
            stored = type(self).objects.only("data_type").get(pk=self.pk)
            if (
                stored.data_type != self.data_type
                and ProductAttributeValue.objects.filter(
                    attribute_definition=self
                ).exists()
            ):
                raise ValueError(
                    "Attribute data_type is immutable once product values exist."
                )
        return super().save(*args, **kwargs)


class AttributeChoice(models.Model):
    """Allowed option for a CHOICE attribute; owned by the attribute definition."""

    attribute_definition = models.ForeignKey(
        AttributeDefinition, on_delete=models.CASCADE, related_name="choices"
    )
    value = models.CharField(max_length=100)
    label = models.CharField(max_length=100)
    display_order = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["attribute_definition", "value"],
                name="unique_attribute_choice_value",
            )
        ]
        ordering = ["display_order", "value"]

    def __str__(self):
        return f"{self.attribute_definition.name}: {self.label}"


class CategoryAttribute(models.Model):
    """Assignment of an attribute to a category with per-category behaviour flags."""

    category = models.ForeignKey(
        Category, on_delete=models.CASCADE, related_name="attribute_assignments"
    )
    attribute_definition = models.ForeignKey(
        AttributeDefinition,
        on_delete=models.CASCADE,
        related_name="category_assignments",
    )
    is_required = models.BooleanField(default=False)
    is_filterable = models.BooleanField(default=False)
    is_invoice_visible = models.BooleanField(default=False)
    display_order = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["category", "attribute_definition"],
                name="unique_category_attribute",
            )
        ]
        ordering = ["display_order", "attribute_definition__name"]

    def __str__(self):
        return f"{self.category.name} → {self.attribute_definition.name}"


class ProductAttributeValue(models.Model):
    """Typed dynamic attribute value for a product; exactly one value_* column is populated."""

    product = models.ForeignKey(
        "Product", on_delete=models.CASCADE, related_name="attribute_values"
    )
    attribute_definition = models.ForeignKey(
        AttributeDefinition, on_delete=models.PROTECT, related_name="product_values"
    )
    value_text = models.TextField(blank=True, null=True)
    value_integer = models.BigIntegerField(null=True, blank=True)
    value_number = models.DecimalField(
        max_digits=14, decimal_places=3, null=True, blank=True
    )
    value_boolean = models.BooleanField(null=True, blank=True)
    value_date = models.DateField(null=True, blank=True)
    value_choice = models.ForeignKey(
        AttributeChoice,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="product_values",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["product", "attribute_definition"],
                name="unique_product_attribute_value",
            )
        ]
        indexes = [
            models.Index(fields=["attribute_definition", "value_integer"]),
            models.Index(fields=["attribute_definition", "value_number"]),
            models.Index(fields=["attribute_definition", "value_text"]),
            models.Index(fields=["attribute_definition", "value_choice"]),
        ]

    def __str__(self):
        return f"{self.product.name}: {self.attribute_definition.code}"

    def typed_value(self):
        """Return the strongly typed Python value for this row."""
        data_type = self.attribute_definition.data_type
        if data_type == AttributeDefinition.TYPE_TEXT:
            return self.value_text
        if data_type == AttributeDefinition.TYPE_INTEGER:
            return self.value_integer
        if data_type == AttributeDefinition.TYPE_DECIMAL:
            return self.value_number
        if data_type == AttributeDefinition.TYPE_BOOLEAN:
            return self.value_boolean
        if data_type == AttributeDefinition.TYPE_DATE:
            return self.value_date
        if data_type == AttributeDefinition.TYPE_CHOICE:
            return self.value_choice.value if self.value_choice else None
        return None

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Product attribute values cannot be edited in place; replace through the product API."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if not getattr(self, "_allow_service_update", False):
            raise ValueError(
                "Product attribute values cannot be deleted directly; use the product API."
            )
        return super().delete(*args, **kwargs)


class Supplier(models.Model):
    GSTIN_PATTERN = r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$"

    name = models.CharField(max_length=255)
    contact_info = models.CharField(max_length=255, blank=True)
    gstin = models.CharField(max_length=15, blank=True)
    address = models.TextField(blank=True)
    state = models.CharField(max_length=100, blank=True)
    state_code = models.CharField(max_length=10, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.name


class Warehouse(models.Model):
    name = models.CharField(max_length=255)
    code = models.CharField(max_length=50, unique=True)
    address = models.TextField(blank=True)
    state = models.CharField(max_length=100, blank=True)
    state_code = models.CharField(max_length=10, blank=True)
    is_active = models.BooleanField(default=True)
    # False for holding locations such as Damaged / Quarantine: their stock
    # stays tracked and visible but is never billed from and is left out of
    # sellable figures (Product.current_stock, dashboard stock).
    is_sellable = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class TaxRate(models.Model):
    name = models.CharField(max_length=50, unique=True)
    rate = models.DecimalField(max_digits=5, decimal_places=2)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.name} ({self.rate}%)"


class Product(models.Model):
    UNIT_CARTON = "carton"
    UNIT_BOX = "box"
    UNIT_PIECE = "piece"
    UNIT_CHOICES = [
        (UNIT_CARTON, "Carton"),
        (UNIT_BOX, "Box"),
        (UNIT_PIECE, "Piece"),
    ]

    name = models.CharField(max_length=255)
    base_unit = models.CharField(
        max_length=20, choices=UNIT_CHOICES, default=UNIT_PIECE
    )
    category = models.CharField(max_length=100, blank=True)
    brand = models.CharField(max_length=100, blank=True)
    unit_type = models.CharField(
        max_length=20, choices=UNIT_CHOICES, default=UNIT_PIECE
    )
    unit_conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=1,
        validators=[MinValueValidator(0.001)],
    )
    sku = models.CharField(max_length=64, unique=True, null=True, blank=True)
    mrp = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(Decimal("0.00"))],
    )
    default_price = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    cost_price = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    tax = models.ForeignKey(
        TaxRate,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="products",
    )
    hsn_sac = models.CharField(max_length=50, blank=True)
    is_tax_applicable = models.BooleanField(default=True)
    current_stock = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    low_stock_threshold = models.DecimalField(
        max_digits=12, decimal_places=3, default=0
    )
    is_active = models.BooleanField(default=True)
    supplier = models.ForeignKey(
        Supplier,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="products",
    )
    catalogue_category = models.ForeignKey(
        "Category",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="products",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [models.Index(fields=["name", "category", "brand"])]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if self.pk is not None and not getattr(
            self, "_allow_stock_cache_update", False
        ):
            loaded_stock = getattr(self, "_loaded_current_stock", self.current_stock)
            if self.current_stock != loaded_stock:
                raise ValueError(
                    "Product stock is derived from inventory movements and cannot be edited directly."
                )
        return super().save(*args, **kwargs)

    @classmethod
    def from_db(cls, db, field_names, values):
        instance = super().from_db(db, field_names, values)
        instance._loaded_current_stock = instance.current_stock
        return instance

    @property
    def units_per_master_box(self):
        """Return the product's units_per_master_box integer value, or None."""
        if hasattr(self, "_units_per_master_box"):
            return self._units_per_master_box
        if hasattr(self, "_prefetched_objects_cache") and "attribute_values" in self._prefetched_objects_cache:
            for pav in self.attribute_values.all():
                attr_def = getattr(pav, "attribute_definition", None)
                attr_code = getattr(attr_def, "code", None)
                attr_active = getattr(attr_def, "is_active", True)
                if attr_code == "units_per_master_box" and attr_active:
                    val = pav.value_integer
                    return val if val and val > 0 else None
            return None
        val = (
            self.attribute_values.filter(
                attribute_definition__code="units_per_master_box",
                attribute_definition__is_active=True,
            )
            .values_list("value_integer", flat=True)
            .first()
        )
        if val is not None and val > 0:
            return val
        return None

    @units_per_master_box.setter
    def units_per_master_box(self, val):
        self._units_per_master_box = val


class SupplierPurchasePricing(models.Model):
    """Supplier-specific purchase rate fixed per MRP slab."""

    supplier = models.ForeignKey(
        Supplier, on_delete=models.CASCADE, related_name="purchase_pricings"
    )
    mrp = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    rate_per_piece = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["mrp"]
        constraints = [
            models.UniqueConstraint(
                fields=["supplier", "mrp"],
                name="unique_supplier_mrp_purchase_pricing",
            )
        ]

    def clean(self):
        super().clean()
        if self.mrp is not None and self.mrp <= Decimal("0.00"):
            raise ValidationError({"mrp": "MRP must be greater than 0."})
        if self.rate_per_piece is not None and self.rate_per_piece <= Decimal("0.00"):
            raise ValidationError({"rate_per_piece": "Rate per piece must be greater than 0."})
        if self.supplier_id and not self.supplier.is_active:
            raise ValidationError({"supplier": "Cannot configure pricing for an inactive supplier."})

    def __str__(self):
        return f"{self.supplier.name} - MRP ₹{self.mrp}: ₹{self.rate_per_piece}/pc"


class StockLedger(models.Model):
    OPENING_STOCK = "OPENING_STOCK"
    PURCHASE = "PURCHASE"
    PURCHASE_REVERSAL = "PURCHASE_REVERSAL"
    SALE = "SALE"
    SALE_REVERSAL = "SALE_REVERSAL"
    SALES_RETURN = "SALES_RETURN"
    PURCHASE_RETURN = "PURCHASE_RETURN"
    DAMAGE = "DAMAGE"
    ADJUSTMENT = "ADJUSTMENT"
    TRANSFER_IN = "TRANSFER_IN"
    TRANSFER_OUT = "TRANSFER_OUT"
    STOCK_ADJUSTMENT_IN = "STOCK_ADJUSTMENT_IN"
    STOCK_ADJUSTMENT_OUT = "STOCK_ADJUSTMENT_OUT"
    WAREHOUSE_TRANSFER_IN = "WAREHOUSE_TRANSFER_IN"
    WAREHOUSE_TRANSFER_OUT = "WAREHOUSE_TRANSFER_OUT"
    MOVEMENT_CHOICES = [
        (value, value.replace("_", " ").title())
        for value in [
            OPENING_STOCK,
            PURCHASE,
            PURCHASE_REVERSAL,
            SALE,
            SALE_REVERSAL,
            SALES_RETURN,
            PURCHASE_RETURN,
            DAMAGE,
            ADJUSTMENT,
            TRANSFER_IN,
            TRANSFER_OUT,
            STOCK_ADJUSTMENT_IN,
            STOCK_ADJUSTMENT_OUT,
            WAREHOUSE_TRANSFER_IN,
            WAREHOUSE_TRANSFER_OUT,
        ]
    ]
    product = models.ForeignKey(
        Product, on_delete=models.CASCADE, related_name="stock_entries"
    )
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="stock_entries"
    )
    quantity_change = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(-999999999)]
    )
    quantity_delta = models.DecimalField(
        max_digits=12, decimal_places=3, null=True, blank=True
    )
    movement_type = models.CharField(
        max_length=30, choices=MOVEMENT_CHOICES, default=ADJUSTMENT
    )
    reference = models.CharField(max_length=255, blank=True)
    reference_type = models.CharField(max_length=50, blank=True)
    reference_id = models.PositiveBigIntegerField(null=True, blank=True)
    unit_cost = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    reason = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="stock_movements",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["product", "warehouse", "created_at"])]

    def __str__(self):
        return f"{self.product.name} {self.quantity_change} ({self.movement_type})"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Stock ledger entries are immutable; create a compensating movement."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Stock ledger entries cannot be deleted.")


class InventoryBalance(models.Model):
    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="inventory_balances"
    )
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="inventory_balances"
    )
    quantity_on_hand = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(0)]
    )
    average_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=0, validators=[MinValueValidator(0)]
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["product", "warehouse"], name="unique_product_warehouse_balance"
            )
        ]

    def __str__(self):
        return f"{self.product.name} @ {self.warehouse.code}: {self.quantity_on_hand}"

    def save(self, *args, **kwargs):
        if self.pk is not None and not getattr(self, "_allow_service_update", False):
            raise ValueError(
                "Inventory balances may only change through inventory services."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Inventory balances cannot be deleted.")


class PurchaseInvoice(models.Model):
    STATE_DRAFT = "DRAFT"
    STATE_POSTED = "POSTED"
    STATE_CANCELLED = "CANCELLED"
    STATE_CHOICES = [
        (STATE_DRAFT, "Draft"),
        (STATE_POSTED, "Posted"),
        (STATE_CANCELLED, "Cancelled"),
    ]
    TAX_MODE_EXCLUSIVE = "exclusive"
    TAX_MODE_INCLUSIVE = "inclusive"
    TAX_MODE_CHOICES = [
        (TAX_MODE_EXCLUSIVE, "Exclusive"),
        (TAX_MODE_INCLUSIVE, "Inclusive"),
    ]

    supplier = models.ForeignKey(
        Supplier, on_delete=models.PROTECT, related_name="purchase_invoices"
    )
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="purchase_invoices"
    )
    purchase_number = models.CharField(
        max_length=50, blank=True, null=True, unique=True
    )
    supplier_invoice_no = models.CharField(max_length=50, blank=True)
    invoice_date = models.DateField()
    state = models.CharField(max_length=12, choices=STATE_CHOICES, default=STATE_DRAFT)
    tax_mode = models.CharField(
        max_length=10, choices=TAX_MODE_CHOICES, default=TAX_MODE_EXCLUSIVE
    )
    supplier_name_snapshot = models.CharField(max_length=255, blank=True)
    supplier_gstin_snapshot = models.CharField(max_length=25, blank=True)
    supplier_state_snapshot = models.CharField(max_length=100, blank=True)
    supplier_state_code_snapshot = models.CharField(max_length=10, blank=True)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    discount_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    taxable_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    cgst_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    sgst_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    igst_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    notes = models.TextField(blank=True)
    cancellation_reason = models.TextField(blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="cancelled_purchase_invoices",
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_purchase_invoices",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [
            models.Index(fields=["supplier", "supplier_invoice_no"]),
            models.Index(fields=["state", "-invoice_date"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["supplier", "supplier_invoice_no"],
                name="unique_supplier_invoice_no_per_supplier",
                condition=~models.Q(supplier_invoice_no=""),
            )
        ]

    def __str__(self):
        return self.purchase_number or f"Purchase draft #{self.pk}"    # Financial fields that must never change once inventory has moved.
    # cancelled_at/cancelled_by/cancellation_reason are set once by the
    # POSTED→CANCELLED transition and frozen afterwards by the state guard.
    IMMUTABLE_FIELDS = [
        "supplier_id",
        "warehouse_id",
        "purchase_number",
        "supplier_invoice_no",
        "invoice_date",
        "tax_mode",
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
        "posted_at",
    ]

    def delete(self, *args, **kwargs):
        if self.state != self.STATE_DRAFT:
            raise ValueError("Only draft purchases can be deleted.")
        return super().delete(*args, **kwargs)

    def save(self, *args, **kwargs):
        if self.pk is not None:
            stored = type(self).objects.only(
                "state", *type(self).IMMUTABLE_FIELDS
            ).get(pk=self.pk)
            if (
                self.state != stored.state
                and not getattr(self, "_allow_lifecycle_transition", False)
            ):
                raise ValueError(
                    "Purchase lifecycle transitions must use purchase services."
                )
            if stored.state in {self.STATE_POSTED, self.STATE_CANCELLED}:
                if any(
                    getattr(self, field) != getattr(stored, field)
                    for field in self.IMMUTABLE_FIELDS
                ):
                    raise ValueError(
                        "Posted and cancelled purchase financial fields are immutable."
                    )
        super().save(*args, **kwargs)


class PurchaseLineItem(models.Model):
    purchase_invoice = models.ForeignKey(
        PurchaseInvoice, on_delete=models.CASCADE, related_name="line_items"
    )
    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="purchase_line_items"
    )
    product_name_snapshot = models.CharField(max_length=255, blank=True)
    sku_snapshot = models.CharField(max_length=64, blank=True)
    hsn_sac_snapshot = models.CharField(max_length=50, blank=True)
    base_unit_snapshot = models.CharField(max_length=20, blank=True)
    quantity = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(0.001)]
    )
    purchase_unit_name = models.CharField(max_length=50, default="piece")
    conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=1,
        validators=[MinValueValidator(0.001)],
    )
    base_quantity = models.DecimalField(
        max_digits=12, decimal_places=3, default=0
    )
    rate = models.DecimalField(
        max_digits=12, decimal_places=2, default=0, validators=[MinValueValidator(0)]
    )
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    tax_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cgst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    cgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    sgst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    sgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    igst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=0)
    igst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    taxable_value = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    line_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    unit_cost_snapshot = models.DecimalField(
        max_digits=12, decimal_places=2, default=0
    )
    created_at = models.DateTimeField(auto_now_add=True)

    IMMUTABLE_FIELDS = [
        "purchase_invoice_id",
        "product_id",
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

    def __str__(self):
        return f"{self.purchase_invoice} - {self.product_name_snapshot or self.product.name}"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            stored = type(self).objects.get(pk=self.pk)
            if stored.purchase_invoice.state != PurchaseInvoice.STATE_DRAFT:
                if any(
                    getattr(self, field) != getattr(stored, field)
                    for field in self.IMMUTABLE_FIELDS
                ):
                    raise ValueError(
                        "Posted and cancelled purchase lines are immutable."
                    )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.purchase_invoice.state != PurchaseInvoice.STATE_DRAFT:
            raise ValueError("Only draft purchase lines can be deleted.")
        return super().delete(*args, **kwargs)


class PurchaseNumberCounter(models.Model):
    """One row per financial year; serializes PI number assignment."""

    fy_code = models.CharField(max_length=10, unique=True)
    last_serial = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)


class PurchaseIdempotencyKey(models.Model):
    key = models.CharField(max_length=255, unique=True)
    request_hash = models.CharField(max_length=64, default="")
    purchase = models.OneToOneField(
        PurchaseInvoice, on_delete=models.PROTECT, related_name="idempotency_record"
    )
    created_at = models.DateTimeField(auto_now_add=True)


class StockAdjustment(models.Model):
    """Authoritative record for controlled physical stock adjustments."""

    ADJUSTMENT_TYPE_IN = "STOCK_ADJUSTMENT_IN"
    ADJUSTMENT_TYPE_OUT = "STOCK_ADJUSTMENT_OUT"
    ADJUSTMENT_TYPE_CHOICES = [
        (ADJUSTMENT_TYPE_IN, "Stock Adjustment In"),
        (ADJUSTMENT_TYPE_OUT, "Stock Adjustment Out"),
    ]

    UNIT_PIECE = "piece"
    UNIT_MASTER_BOX = "master box"
    UNIT_CHOICES = [
        (UNIT_PIECE, "Piece"),
        (UNIT_MASTER_BOX, "Master Box"),
    ]

    REASON_PHYSICAL_COUNT_INCREASE = "Physical Count Increase"
    REASON_FOUND_STOCK = "Found Stock"
    REASON_PHYSICAL_COUNT_DECREASE = "Physical Count Decrease"
    REASON_DAMAGED = "Damaged"
    REASON_EXPIRED = "Expired"
    REASON_MISSING_SHORT = "Missing/Short"
    REASON_OTHER = "Other"

    REASONS_IN = [
        REASON_PHYSICAL_COUNT_INCREASE,
        REASON_FOUND_STOCK,
        REASON_OTHER,
    ]
    REASONS_OUT = [
        REASON_PHYSICAL_COUNT_DECREASE,
        REASON_DAMAGED,
        REASON_EXPIRED,
        REASON_MISSING_SHORT,
        REASON_OTHER,
    ]

    adjustment_number = models.CharField(max_length=50, unique=True)
    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="stock_adjustments"
    )
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="stock_adjustments"
    )
    adjustment_type = models.CharField(max_length=30, choices=ADJUSTMENT_TYPE_CHOICES)
    quantity = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))]
    )
    unit = models.CharField(max_length=50, choices=UNIT_CHOICES, default=UNIT_PIECE)
    conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=1,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    base_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    cost_per_base_unit_snapshot = models.DecimalField(
        max_digits=12, decimal_places=2, validators=[MinValueValidator(0)]
    )
    adjustment_value = models.DecimalField(
        max_digits=14, decimal_places=2, validators=[MinValueValidator(0)]
    )
    reason = models.CharField(max_length=100)
    note = models.TextField(blank=True)
    effective_date = models.DateField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_stock_adjustments",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["product", "warehouse", "-effective_date"]),
            models.Index(fields=["adjustment_type", "-effective_date"]),
        ]

    def __str__(self):
        return f"{self.adjustment_number} ({self.adjustment_type}): {self.product.name} {self.base_quantity} pcs"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Stock adjustments are append-only historical records and cannot be edited."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Stock adjustments cannot be deleted.")


class StockAdjustmentNumberCounter(models.Model):
    """One row per financial year; serializes StockAdjustment number assignment."""

    fy_code = models.CharField(max_length=10, unique=True)
    last_serial = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    def delete(self, *args, **kwargs):
        raise ValueError("Adjustment number counters cannot be deleted.")


class StockAdjustmentIdempotencyKey(models.Model):
    key = models.CharField(max_length=255, unique=True)
    request_hash = models.CharField(max_length=64, default="")
    adjustment = models.OneToOneField(
        StockAdjustment, on_delete=models.PROTECT, related_name="idempotency_record"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Stock adjustment idempotency keys are append-only.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Stock adjustment idempotency keys cannot be deleted.")


class OpeningStock(models.Model):
    """Authoritative record for initial opening stock before StockBill tracking."""

    UNIT_PIECE = "piece"
    UNIT_MASTER_BOX = "master box"
    UNIT_CHOICES = [
        (UNIT_PIECE, "Piece"),
        (UNIT_MASTER_BOX, "Master Box"),
    ]

    REASON_INVENTORY_INITIALIZATION = "Inventory Initialization"
    REASON_PHYSICAL_COUNT = "Physical Count"
    REASON_PRE_EXISTING_STOCK = "Pre-existing Stock"
    REASON_OTHER = "Other"

    REASON_CHOICES = [
        (REASON_INVENTORY_INITIALIZATION, "Inventory Initialization"),
        (REASON_PHYSICAL_COUNT, "Physical Count"),
        (REASON_PRE_EXISTING_STOCK, "Pre-existing Stock"),
        (REASON_OTHER, "Other"),
    ]

    opening_stock_number = models.CharField(max_length=50, unique=True)
    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="opening_stocks"
    )
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="opening_stocks"
    )
    quantity = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))]
    )
    unit = models.CharField(max_length=50, choices=UNIT_CHOICES, default=UNIT_PIECE)
    conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=1,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    base_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    cost_per_piece = models.DecimalField(
        max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.00"))]
    )
    opening_value = models.DecimalField(
        max_digits=14, decimal_places=2, validators=[MinValueValidator(Decimal("0.00"))]
    )
    reason = models.CharField(max_length=100)
    note = models.TextField(blank=True)
    effective_date = models.DateField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_opening_stocks",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["product", "warehouse"],
                name="unique_product_warehouse_opening_stock",
            )
        ]
        indexes = [
            models.Index(fields=["product", "warehouse", "-effective_date"]),
            models.Index(fields=["-effective_date"]),
        ]

    def __str__(self):
        return f"{self.opening_stock_number}: {self.product.name} @ {self.warehouse.code} ({self.base_quantity} pcs)"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Opening stock records are append-only historical records and cannot be edited."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Opening stock records cannot be deleted.")


class OpeningStockNumberCounter(models.Model):
    """One row per financial year; serializes OpeningStock number assignment."""

    fy_code = models.CharField(max_length=10, unique=True)
    last_serial = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    def delete(self, *args, **kwargs):
        raise ValueError("Opening stock number counters cannot be deleted.")


class OpeningStockIdempotencyKey(models.Model):
    key = models.CharField(max_length=255, unique=True)
    request_hash = models.CharField(max_length=64, default="")
    opening_stock = models.OneToOneField(
        OpeningStock, on_delete=models.PROTECT, related_name="idempotency_record"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Opening stock idempotency keys are append-only.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Opening stock idempotency keys cannot be deleted.")


class WarehouseTransfer(models.Model):
    """Inter-warehouse atomic stock transfer (header).

    Moves one or more products (WarehouseTransferLineItem rows) between two
    active warehouses without changing the business's total inventory.
    Header and lines are append-only and strictly immutable once created.
    """

    UNIT_PIECE = "piece"
    UNIT_MASTER_BOX = "master box"
    UNIT_CHOICES = [
        (UNIT_PIECE, "Piece"),
        (UNIT_MASTER_BOX, "Master Box"),
    ]

    REASON_REPLENISHMENT = "Stock Replenishment"
    REASON_INTER_BRANCH = "Inter-branch Transfer"
    REASON_ORDER_FULFILLMENT = "Order Fulfillment"
    REASON_REBALANCING = "Excess Stock Rebalancing"
    REASON_OTHER = "Other"

    REASON_CHOICES = [
        (REASON_REPLENISHMENT, "Stock Replenishment"),
        (REASON_INTER_BRANCH, "Inter-branch Transfer"),
        (REASON_ORDER_FULFILLMENT, "Order Fulfillment"),
        (REASON_REBALANCING, "Excess Stock Rebalancing"),
        (REASON_OTHER, "Other"),
    ]

    transfer_number = models.CharField(max_length=50, unique=True)
    source_warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="transfers_out"
    )
    destination_warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="transfers_in"
    )
    # Sum of the line values; the products themselves live on line_items.
    transfer_value = models.DecimalField(
        max_digits=14, decimal_places=2, validators=[MinValueValidator(Decimal("0.00"))]
    )
    reason = models.CharField(max_length=100)
    note = models.TextField(blank=True)
    effective_date = models.DateField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_warehouse_transfers",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.CheckConstraint(
                check=~models.Q(source_warehouse=models.F("destination_warehouse")),
                name="different_transfer_warehouses",
            )
        ]
        indexes = [
            models.Index(fields=["-effective_date"]),
            models.Index(fields=["-created_at"]),
        ]

    def __str__(self):
        return f"{self.transfer_number}: {self.source_warehouse.code} -> {self.destination_warehouse.code}"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Warehouse transfers are append-only historical records and cannot be edited."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Warehouse transfers cannot be deleted.")


class WarehouseTransferLineItem(models.Model):
    """One product moved by a WarehouseTransfer. Append-only, like its header."""

    transfer = models.ForeignKey(
        WarehouseTransfer, on_delete=models.PROTECT, related_name="line_items"
    )
    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="transfer_line_items"
    )
    quantity = models.DecimalField(
        max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))]
    )
    unit = models.CharField(
        max_length=50,
        choices=WarehouseTransfer.UNIT_CHOICES,
        default=WarehouseTransfer.UNIT_PIECE,
    )
    conversion_factor = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=1,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    base_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.00"))]
    )
    transfer_value = models.DecimalField(
        max_digits=14, decimal_places=2, validators=[MinValueValidator(Decimal("0.00"))]
    )

    class Meta:
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(
                fields=["transfer", "product"], name="unique_transfer_line_product"
            )
        ]
        indexes = [models.Index(fields=["product", "transfer"])]

    def __str__(self):
        return f"{self.transfer.transfer_number}: {self.product.name} ({self.base_quantity} pcs)"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError(
                "Warehouse transfer lines are append-only historical records and cannot be edited."
            )
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Warehouse transfer lines cannot be deleted.")


class WarehouseTransferNumberCounter(models.Model):
    """One row per financial year; serializes WarehouseTransfer number assignment."""

    fy_code = models.CharField(max_length=10, unique=True)
    last_serial = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    def delete(self, *args, **kwargs):
        raise ValueError("Transfer number counters cannot be deleted.")


class WarehouseTransferIdempotencyKey(models.Model):
    key = models.CharField(max_length=255, unique=True)
    request_hash = models.CharField(max_length=64, default="")
    transfer = models.OneToOneField(
        WarehouseTransfer, on_delete=models.PROTECT, related_name="idempotency_record"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Warehouse transfer idempotency keys are append-only.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Warehouse transfer idempotency keys cannot be deleted.")


class SupplierReturn(models.Model):
    """Goods sent back to a supplier for 1:1 replacement (append-only).

    The minimal exit leg for damaged stock: base units leave a warehouse
    (by default Damaged / Quarantine) with a PURCHASE_RETURN movement. Its
    value (quantity x unit_cost) is a debit on the supplier ledger until
    the replacement arrives (SupplierReplacementReceipt). Not a GST debit
    note and not a write-off.
    """

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="returns")
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="supplier_returns")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="supplier_returns")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    value = models.DecimalField(max_digits=14, decimal_places=2)
    return_date = models.DateField()
    reference = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="supplier_returns")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-return_date", "-id"]
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="supplier_return_quantity_positive"),
        ]

    def __str__(self):
        return f"{self.display_number}: {self.quantity} x {self.product.name} to {self.supplier.name}"

    @property
    def display_number(self):
        return f"SR-{self.pk}"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Supplier returns are append-only and cannot be edited.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Supplier returns cannot be deleted.")


class SupplierReplacementReceipt(models.Model):
    """Replacement goods received against a SupplierReturn (append-only).

    Valued at the return's unit cost, so a full 1:1 replacement nets the
    supplier ledger back to zero. Stock enters a warehouse (by default
    Main) with a PURCHASE movement referencing "supplier_replacement".
    """

    supplier_return = models.ForeignKey(SupplierReturn, on_delete=models.PROTECT, related_name="replacements")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="supplier_replacements")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    value = models.DecimalField(max_digits=14, decimal_places=2)
    receipt_date = models.DateField()
    reference = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="supplier_replacements")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["receipt_date", "id"]
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="supplier_replacement_quantity_positive"),
        ]

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Replacement receipts are append-only and cannot be edited.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Replacement receipts cannot be deleted.")


class SupplierPayment(models.Model):
    """Money paid to a supplier: append-only, exactly like billing.Payment.

    Not tied to a particular purchase: round-figure advances and part
    payments are drawn down by posted purchases on the supplier ledger
    (inventory.supplier_ledger). There is no opening-balance field.
    """

    MODE_BANK_TRANSFER = "BANK_TRANSFER"
    MODE_CASH = "CASH"
    MODE_UPI = "UPI"
    MODE_CHOICES = [
        (MODE_BANK_TRANSFER, "Bank transfer"),
        (MODE_CASH, "Cash"),
        (MODE_UPI, "UPI"),
    ]

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="payments")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    payment_date = models.DateField(default=timezone.localdate)
    mode = models.CharField(max_length=20, choices=MODE_CHOICES, default=MODE_BANK_TRANSFER)
    reference = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="supplier_payments")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-payment_date", "-id"]
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="supplier_payment_amount_positive"),
        ]

    def __str__(self):
        return f"{self.supplier.name} - {self.amount}"

    def save(self, *args, **kwargs):
        if self.pk is not None:
            stored = type(self).objects.only("supplier_id", "amount", "payment_date", "mode").get(pk=self.pk)
            if any(getattr(self, field) != getattr(stored, field) for field in ["supplier_id", "amount", "payment_date", "mode"]):
                raise ValueError("Supplier payments are append-only and cannot be edited.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Supplier payments are append-only and cannot be deleted.")


class SupplierPaymentReversal(models.Model):
    """Undoes all or part of a SupplierPayment; mirrors billing.PaymentReversal."""

    payment = models.ForeignKey(SupplierPayment, on_delete=models.PROTECT, related_name="reversals")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.TextField()
    reversed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="supplier_payment_reversals")
    created_at = models.DateTimeField(auto_now_add=True)

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise ValueError("Supplier payment reversals are immutable after creation.")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Supplier payment reversals cannot be deleted.")
