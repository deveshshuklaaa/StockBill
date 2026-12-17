"""Dead-stock analytics. Pure function: no request objects, no writes."""

from datetime import datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import DecimalField, ExpressionWrapper, F, Max, Min, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone

from billing.models import Invoice, InvoiceLineItem
from inventory.models import InventoryBalance, Product, StockLedger
from inventory.services import get_default_warehouse

NOTES = [
    "Products without warehouse balances are not included.",
    "Products with stock but no stock-movement history can't be dated, so they are not included.",
]
_QTY = DecimalField(max_digits=18, decimal_places=3)
_MONEY = DecimalField(max_digits=18, decimal_places=2)
_VALUE = ExpressionWrapper(
    F("quantity_on_hand") * F("average_cost"), output_field=DecimalField(max_digits=24, decimal_places=6)
)


def _money(value):
    return str(Decimal(value or 0).quantize(Decimal("0.01")))


def _qty(value):
    return str(Decimal(value or 0).quantize(Decimal("0.001")))


def dead_stock(days=90, warehouse=None):
    today = timezone.localdate()
    cutoff = today - timedelta(days=days)

    if warehouse is not None:
        balance_scope = Q(warehouse=warehouse)
        ledger_scope = Q(warehouse=warehouse)
    else:
        balance_scope = Q(warehouse__is_sellable=True)
        ledger_scope = Q(warehouse__is_sellable=True)

    balances = InventoryBalance.objects.filter(balance_scope)
    inventory_value = balances.aggregate(v=Sum(_VALUE))["v"] or Decimal(0)

    def per_product(model_qs, agg):
        return Subquery(
            model_qs.filter(product=OuterRef("pk"))
            .values("product")
            .annotate(x=agg)
            .values("x")[:1]
        )

    lines = InvoiceLineItem.objects.filter(invoice__state=Invoice.STATE_POSTED)
    if warehouse is not None:
        condition = Q(invoice__source_warehouse=warehouse)
        if warehouse.pk == get_default_warehouse().pk:
            condition |= Q(invoice__source_warehouse__isnull=True)
        lines = lines.filter(condition)

    # created_at local date <= cutoff  <=>  created_at < start of the following local day
    stocked_bound = timezone.make_aware(datetime.combine(cutoff + timedelta(days=1), time.min))

    products = (
        Product.objects.annotate(
            qty=Coalesce(per_product(balances, Sum("quantity_on_hand")), Value(Decimal(0)), output_field=_QTY),
            value=Coalesce(per_product(balances, Sum(_VALUE)), Value(Decimal(0)), output_field=_MONEY),
            last_sold=per_product(lines, Max("invoice__invoice_date")),
            first_stocked=per_product(StockLedger.objects.filter(ledger_scope), Min("created_at")),
        )
        .filter(qty__gt=0, first_stocked__lt=stocked_bound)
        .filter(Q(last_sold__isnull=True) | Q(last_sold__lte=cutoff))
        .select_related("catalogue_category")
        .order_by("-value", "name", "id")
    )

    rows = []
    total_value = Decimal(0)
    for product in products:
        total_value += product.value
        category = product.catalogue_category
        rows.append(
            {
                "product": {
                    "id": product.pk,
                    "name": product.name,
                    "category": category.name if category else None,
                },
                "qty_on_hand": _qty(product.qty),
                "stock_value": _money(product.value),
                "last_sold": product.last_sold.isoformat() if product.last_sold else None,
                "days_since_sale": (today - product.last_sold).days if product.last_sold else None,
                "stocked_since": timezone.localtime(product.first_stocked).date().isoformat(),
            }
        )

    share = None
    if inventory_value > 0:
        share = str((total_value / inventory_value * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))
    return {
        "as_of": today.isoformat(),
        "days": days,
        "warehouse": {"id": warehouse.pk, "name": warehouse.name} if warehouse else None,
        "rows": rows,
        "totals": {
            "count": len(rows),
            "stock_value": _money(total_value),
            "inventory_value": _money(inventory_value),
            "share_pct": share,
        },
        "notes": list(NOTES),
    }
