from decimal import Decimal

from django.db import connection, models, transaction
from rest_framework import serializers

from .models import InventoryBalance, Product, StockLedger, Warehouse

_UNIT_WORDS = {
    Product.UNIT_PIECE: ("piece", "pieces"),
    Product.UNIT_BOX: ("box", "boxes"),
    Product.UNIT_CARTON: ("carton", "cartons"),
}


def stock_quantity_text(quantity, unit=Product.UNIT_PIECE):
    """A stock quantity as a shopkeeper would say it: ``Decimal("40.000")``
    in pieces reads "40 pieces", ``Decimal("2.500")`` boxes "2.5 boxes"."""
    quantity = Decimal(quantity)
    number = f"{quantity.normalize():f}" if quantity else "0"
    singular, plural = _UNIT_WORDS.get(unit, (unit or "unit", unit or "units"))
    return f"{number} {singular if quantity == 1 else plural}"


def insufficient_stock_message(product, available):
    """Plain-language 'not enough stock' error naming the product and what is left."""
    if available <= 0:
        return f"Not enough stock for {product.name} — none available."
    return f"Not enough stock for {product.name} — only {stock_quantity_text(available, product.base_unit)} available."


DEFAULT_WAREHOUSE_CODE = "MAIN"
# Holding location for damaged returns awaiting 1:1 supplier replacement.
# Created by migration inventory 0018; never sellable.
DAMAGED_WAREHOUSE_CODE = "DAMAGED"
DAMAGED_WAREHOUSE_NAME = "Damaged / Quarantine"


def get_default_warehouse():
    warehouse, _ = Warehouse.objects.get_or_create(
        code=DEFAULT_WAREHOUSE_CODE,
        defaults={"name": "Main Warehouse", "address": ""},
    )
    return warehouse


def get_damaged_warehouse():
    warehouse, _ = Warehouse.objects.get_or_create(
        code=DAMAGED_WAREHOUSE_CODE,
        defaults={"name": DAMAGED_WAREHOUSE_NAME, "address": "", "is_sellable": False},
    )
    return warehouse


def sellable_stock_total(product):
    """Σ quantity on hand in sellable warehouses: the Product.current_stock cache.

    Non-sellable warehouses (Damaged / Quarantine) keep their balances and
    ledger but are left out, so product lists, the invoice "available" hint
    and low-stock alerts only count stock that can actually be sold. With no
    non-sellable stock this equals the all-warehouse sum, as before.
    """
    return InventoryBalance.objects.filter(
        product=product, warehouse__is_sellable=True
    ).aggregate(total=models.Sum("quantity_on_hand"))["total"] or Decimal("0.000")


def ensure_inventory_balance(*, product, warehouse=None, created_by=None):
    warehouse = warehouse or get_default_warehouse()
    balance = InventoryBalance.objects.filter(product=product, warehouse=warehouse).first()
    if balance is not None:
        return balance

    is_default = (warehouse.code == DEFAULT_WAREHOUSE_CODE)
    has_any_balance = InventoryBalance.objects.filter(product=product).exists()
    bootstrap_stock = bool(is_default and not has_any_balance and product.current_stock)

    defaults = {
        "quantity_on_hand": (product.current_stock or Decimal("0.000")) if bootstrap_stock else Decimal("0.000"),
        "average_cost": (product.cost_price or Decimal("0.00")) if bootstrap_stock else Decimal("0.00"),
    }
    balance, created = InventoryBalance.objects.get_or_create(
        product=product,
        warehouse=warehouse,
        defaults=defaults,
    )
    if created and bootstrap_stock:
        StockLedger.objects.create(
            product=product,
            warehouse=warehouse,
            quantity_change=product.current_stock,
            quantity_delta=product.current_stock,
            movement_type=StockLedger.OPENING_STOCK,
            reference_type="legacy_product_stock",
            reference_id=product.pk,
            reason="Compatibility bootstrap from Product.current_stock",
            created_by=created_by,
        )
    return balance


@transaction.atomic
def adjust_inventory(*, product, quantity_delta, movement_type, created_by=None, reference_type="", reference_id=None, unit_cost=None, reason="", warehouse=None):
    """Apply one base-unit inventory movement and its matching audit event atomically."""
    warehouse = warehouse or get_default_warehouse()
    delta = Decimal(quantity_delta)
    if delta == 0:
        raise serializers.ValidationError({"quantity": "Inventory movement cannot be zero."})

    balance = ensure_inventory_balance(product=product, warehouse=warehouse, created_by=created_by)
    balance = InventoryBalance.objects.select_for_update().get(pk=balance.pk)
    next_quantity = balance.quantity_on_hand + delta
    if next_quantity < 0:
        raise serializers.ValidationError(
            {"quantity": insufficient_stock_message(product, balance.quantity_on_hand)}
        )
    balance.quantity_on_hand = next_quantity
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL stockbill.allow_inventory_mutation = 'on'")
    balance._allow_service_update = True
    balance.save(update_fields=["quantity_on_hand", "updated_at"])

    StockLedger.objects.create(
        product=product,
        warehouse=warehouse,
        quantity_change=delta,
        quantity_delta=delta,
        movement_type=movement_type,
        reference_type=reference_type,
        reference_id=reference_id,
        unit_cost=unit_cost,
        reason=reason,
        created_by=created_by,
    )

    # Keep the legacy global cache synchronized until all consumers migrate to balances.
    total_stock = sellable_stock_total(product)
    product._allow_stock_cache_update = True
    product.current_stock = total_stock
    product.save(update_fields=["current_stock", "updated_at"])
    return balance

