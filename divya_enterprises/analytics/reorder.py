"""Reorder suggestions. Pure function: no request objects, no writes."""

import math
from datetime import datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import connection
from django.db.models import (
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Max,
    Min,
    OuterRef,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce
from django.utils import timezone

from inventory.models import InventoryBalance, Product, PurchaseInvoice, PurchaseLineItem, StockLedger, Warehouse

from .queries import net_lines

FORMULA = (
    "reorder point = max(avg daily sales × lead time + avg daily sales × safety days, low-stock level); "
    "suggested = avg daily sales × cover days + reorder point − on hand, rounded up"
)
MIN_EFFECTIVE_DAYS = 7
LEAD_HISTORY_DAYS = 364
MIN_PURCHASES_FOR_LEAD = 3
_QTY = DecimalField(max_digits=18, decimal_places=3)
_ZERO = Decimal(0)
_MILLI = Decimal("0.001")


def _qty(value):
    return str(Decimal(value or 0).quantize(_MILLI, rounding=ROUND_HALF_UP))


def _local_start(day):
    return timezone.make_aware(datetime.combine(day, time.min))


def _per_product(queryset, aggregate, output_field=None):
    return Subquery(
        queryset.filter(product=OuterRef("pk")).values("product").annotate(x=aggregate).values("x")[:1],
        output_field=output_field,
    )


def _stockout_counts(window_start, window_end_exclusive, warehouse):
    """{product_id: number of SALE movements in the window after which running stock is <= 0}.

    One parameterised query: a window SUM over the whole scoped ledger (all time) and the
    SALE/date filter applied outside it, so the filter cannot shrink the running total.
    """
    ledger = StockLedger._meta.db_table
    warehouse_table = Warehouse._meta.db_table
    params = []
    if warehouse is not None:
        scope = "WHERE l.warehouse_id = %s"
        params.append(warehouse.pk)
    else:
        scope = f"JOIN {warehouse_table} w ON w.id = l.warehouse_id WHERE w.is_sellable"
    sql = f"""
        SELECT t.product_id, COUNT(*)
        FROM (
            SELECT l.product_id, l.movement_type, l.created_at, l.quantity_change,
                   SUM(l.quantity_change) OVER (
                       PARTITION BY l.product_id ORDER BY l.created_at, l.id
                   ) AS running
            FROM {ledger} l
            {scope}
        ) t
        WHERE t.movement_type = %s AND t.created_at >= %s AND t.created_at < %s AND t.running <= 0
          AND t.running - t.quantity_change > 0  -- one count per run-out, not per sale below zero
        GROUP BY t.product_id
    """  # noqa: S608 - only table names from model metadata are interpolated; values are bound
    params += [StockLedger.SALE, window_start, window_end_exclusive]
    with connection.cursor() as cursor:
        cursor.execute(sql, params)
        return {product_id: count for product_id, count in cursor.fetchall()}


def reorder(days=90, safety_days=7, cover_days=30, default_lead_days=7, warehouse=None):
    today = timezone.localdate()
    window_from = today - timedelta(days=days - 1)

    if warehouse is not None:
        balance_scope = Q(warehouse=warehouse)
        ledger_scope = Q(warehouse=warehouse)
    else:
        balance_scope = Q(warehouse__is_sellable=True)
        ledger_scope = Q(warehouse__is_sellable=True)

    sold_expr = ExpressionWrapper(
        # credit-note quantities are already base units (billing.services.create_credit_note)
        F("quantity") * F("conversion_factor") - F("cn_qty"), output_field=_QTY
    )
    sales = net_lines(window_from, today, warehouse)
    purchases = PurchaseLineItem.objects.filter(
        purchase_invoice__state=PurchaseInvoice.STATE_POSTED,
        purchase_invoice__invoice_date__gte=today - timedelta(days=LEAD_HISTORY_DAYS),
        purchase_invoice__invoice_date__lte=today,
    )

    # Supplier fallback: the supplier on the product's most recent POSTED purchase bill.
    _latest_purchase = PurchaseLineItem.objects.filter(
        product=OuterRef("pk"), purchase_invoice__state=PurchaseInvoice.STATE_POSTED
    ).order_by("-purchase_invoice__invoice_date", "-purchase_invoice_id")

    products = list(
        Product.objects.filter(is_active=True)
        .annotate(
            on_hand=Coalesce(
                _per_product(InventoryBalance.objects.filter(balance_scope), Sum("quantity_on_hand")),
                Value(_ZERO),
                output_field=_QTY,
            ),
            net_sold=Coalesce(_per_product(sales, Sum(sold_expr), _QTY), Value(_ZERO), output_field=_QTY),
            sales_days=Coalesce(
                _per_product(sales, Count("invoice__invoice_date", distinct=True)), Value(0)
            ),
            first_stocked=_per_product(StockLedger.objects.filter(ledger_scope), Min("created_at")),
            purchase_count=Coalesce(
                _per_product(purchases, Count("purchase_invoice", distinct=True)), Value(0)
            ),
            first_purchase=_per_product(purchases, Min("purchase_invoice__invoice_date")),
            last_purchase=_per_product(purchases, Max("purchase_invoice__invoice_date")),
            last_supplier_id=Subquery(_latest_purchase.values("purchase_invoice__supplier_id")[:1]),
            last_supplier_name=Subquery(_latest_purchase.values("purchase_invoice__supplier__name")[:1]),
        )
        .select_related("supplier", "catalogue_category")
    )

    stockouts = _stockout_counts(_local_start(window_from), _local_start(today + timedelta(days=1)), warehouse)

    rows = []
    enough_data = False
    for product in products:
        if product.sales_days >= 3:
            enough_data = True

        effective_days = days
        if product.first_stocked is not None:
            since = (today - timezone.localtime(product.first_stocked).date()).days + 1
            effective_days = min(days, since)
        effective_days = max(effective_days, MIN_EFFECTIVE_DAYS)

        avg_daily = max(Decimal(product.net_sold) / effective_days, _ZERO)

        if product.purchase_count >= MIN_PURCHASES_FOR_LEAD:
            gap = Decimal((product.last_purchase - product.first_purchase).days) / (product.purchase_count - 1)
            lead_time = int(gap.quantize(Decimal(1), rounding=ROUND_HALF_UP))
            lead_time = min(max(lead_time, 1), 60)
            lead_source = "purchase_history"
        else:
            lead_time = default_lead_days
            lead_source = "default"

        on_hand = Decimal(product.on_hand)
        threshold = Decimal(product.low_stock_threshold)
        safety_stock = avg_daily * safety_days
        reorder_point = max(avg_daily * lead_time + safety_stock, threshold)
        if not (reorder_point > 0 and on_hand <= reorder_point):
            continue
        order_up_to = reorder_point + avg_daily * cover_days
        suggested = max(0, math.ceil(order_up_to - on_hand))
        if on_hand <= 0:
            cover = 0
        elif avg_daily > 0:
            cover = math.floor(on_hand / avg_daily)
        else:
            cover = None

        category = product.catalogue_category
        if product.supplier is not None:
            supplier = {"id": product.supplier.pk, "name": product.supplier.name}
        elif product.last_supplier_id is not None:
            supplier = {"id": product.last_supplier_id, "name": product.last_supplier_name}
        else:
            supplier = None
        rows.append(
            {
                "product": {
                    "id": product.pk,
                    "name": product.name,
                    "category": category.name if category else None,
                    "unit": product.base_unit,
                },
                "supplier": supplier,
                "on_hand": _qty(on_hand),
                "avg_daily_sales": _qty(avg_daily),
                "effective_days": effective_days,
                "sales_days": product.sales_days,
                "lead_time_days": lead_time,
                "lead_time_source": lead_source,
                "safety_stock": _qty(safety_stock),
                "reorder_point": _qty(reorder_point),
                "low_stock_threshold": _qty(threshold),
                "suggested_qty": _qty(suggested),
                "days_of_cover": cover,
                "stockouts": stockouts.get(product.pk, 0),
                "_on_hand": on_hand,
                "_suggested": suggested,
            }
        )

    rows.sort(
        key=lambda r: (
            r["days_of_cover"] is None,
            r["days_of_cover"] if r["days_of_cover"] is not None else 0,
            -r["_suggested"],
            r["product"]["name"].lower(),
            r["product"]["id"],
        )
    )
    out_of_stock = sum(1 for r in rows if r["_on_hand"] <= 0)
    for r in rows:
        del r["_on_hand"], r["_suggested"]

    return {
        "as_of": today.isoformat(),
        "warehouse": {"id": warehouse.pk, "name": warehouse.name} if warehouse else None,
        "params": {
            "days": days,
            "safety_days": safety_days,
            "cover_days": cover_days,
            "default_lead_days": default_lead_days,
        },
        "formula": FORMULA,
        "rows": rows,
        "counts": {
            "listed": len(rows),
            "out_of_stock": out_of_stock,
            "estimated_lead_time": sum(1 for r in rows if r["lead_time_source"] == "purchase_history"),
        },
        "enough_data": enough_data,
    }
