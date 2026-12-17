"""Read-only analytics queries. Pure functions: no request objects, no writes."""

from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import (
    Count,
    DateField,
    DecimalField,
    ExpressionWrapper,
    F,
    OuterRef,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce, TruncDay, TruncMonth, TruncWeek

from billing.models import CreditNoteLineItem, Invoice, InvoiceLineItem
from inventory.services import get_default_warehouse

MONEY_FIELD = DecimalField(max_digits=18, decimal_places=2)
QUANTITY_FIELD = DecimalField(max_digits=18, decimal_places=3)
ZERO_MONEY = Decimal("0.00")
ZERO_QTY = Decimal("0.000")
CENT = Decimal("0.01")
MILLI = Decimal("0.001")

BASIS = (
    "POSTED invoices by invoice date; credit notes subtracted in the original "
    "invoice's period; round-off excluded."
)

_TRUNC = {"day": TruncDay, "week": TruncWeek, "month": TruncMonth}


def _credit_note_sum(expression, output_field):
    """Per-invoice-line sum over the credit-note lines that reference it (Coalesced to 0)."""
    zero = ZERO_QTY if output_field is QUANTITY_FIELD else ZERO_MONEY
    return Coalesce(
        Subquery(
            CreditNoteLineItem.objects.filter(invoice_line_item=OuterRef("pk"))
            .values("invoice_line_item")
            .annotate(total=Sum(expression))
            .values("total")[:1],
            output_field=output_field,
        ),
        Value(zero),
        output_field=output_field,
    )


def bucket_start(day, granularity):
    if granularity == "week":
        return day - timedelta(days=day.weekday())  # Monday
    if granularity == "month":
        return day.replace(day=1)
    return day


def _next_bucket(start, granularity):
    """Start of the following bucket, or None if it would exceed date.max."""
    try:
        if granularity == "day":
            return start + timedelta(days=1)
        if granularity == "week":
            return start + timedelta(days=7)
        return date(start.year + (start.month == 12), start.month % 12 + 1, 1)
    except (OverflowError, ValueError):
        return None


def _money(value):
    return str(Decimal(value or 0).quantize(CENT))


def _qty(value):
    return str(Decimal(value or 0).quantize(MILLI))


def net_lines(from_date, to_date, warehouse=None):
    """POSTED invoice lines in [from, to] (+ warehouse rule) annotated with credit-note reversals."""
    lines = InvoiceLineItem.objects.filter(
        invoice__state=Invoice.STATE_POSTED,
        invoice__invoice_date__gte=from_date,
        invoice__invoice_date__lte=to_date,
    )
    if warehouse is not None:
        condition = Q(invoice__source_warehouse=warehouse)
        if warehouse.pk == get_default_warehouse().pk:
            condition |= Q(invoice__source_warehouse__isnull=True)
        lines = lines.filter(condition)
    return lines.annotate(
        cn_line_total=_credit_note_sum("line_total", MONEY_FIELD),
        cn_tax=_credit_note_sum("tax_amount", MONEY_FIELD),
        cn_qty=_credit_note_sum("quantity", QUANTITY_FIELD),  # CN quantities are base units
        cn_taxable=_credit_note_sum(
            ExpressionWrapper(F("line_total") - F("tax_amount"), output_field=MONEY_FIELD),
            MONEY_FIELD,
        ),
        cn_cogs=ExpressionWrapper(
            F("cn_qty") * F("cost_price_snapshot"), output_field=MONEY_FIELD
        ),
    )


def sales_trend(from_date, to_date, granularity, warehouse=None):
    rows = (
        net_lines(from_date, to_date, warehouse)
        .annotate(period=_TRUNC[granularity]("invoice__invoice_date", output_field=DateField()))
        .values("period")
        .annotate(
            gross=Sum("line_total"),
            gross_taxable=Sum("taxable_value_snapshot"),
            gross_tax=Sum("tax_amount"),
            gross_qty=Sum(F("quantity") * F("conversion_factor"), output_field=QUANTITY_FIELD),  # base units
            credit_notes=Sum("cn_line_total"),
            reversed_taxable=Sum("cn_taxable"),
            reversed_tax=Sum("cn_tax"),
            reversed_qty=Sum("cn_qty"),
            invoice_count=Count("invoice", distinct=True),
        )
    )
    by_period = {}
    for row in rows:
        period = row["period"]
        by_period[period.date() if hasattr(period, "date") else period] = row

    def values_for(row):
        if row is None:
            return {k: Decimal(0) for k in ("revenue", "taxable", "tax", "qty", "credit_notes")} | {
                "invoice_count": 0
            }
        z = Decimal(0)
        return {
            "revenue": (row["gross"] or z) - (row["credit_notes"] or z),
            "taxable": (row["gross_taxable"] or z) - (row["reversed_taxable"] or z),
            "tax": (row["gross_tax"] or z) - (row["reversed_tax"] or z),
            "qty": (row["gross_qty"] or z) - (row["reversed_qty"] or z),
            "credit_notes": row["credit_notes"] or z,
            "invoice_count": row["invoice_count"],
        }

    points = []
    totals = {k: Decimal(0) for k in ("revenue", "taxable", "tax", "qty", "credit_notes")}
    total_invoices = 0
    current = bucket_start(from_date, granularity)
    last = bucket_start(to_date, granularity)
    while current is not None and current <= last:
        v = values_for(by_period.get(current))
        points.append(
            {
                "period": current.isoformat(),
                "revenue": _money(v["revenue"]),
                "taxable": _money(v["taxable"]),
                "tax": _money(v["tax"]),
                "qty": _qty(v["qty"]),
                "invoice_count": v["invoice_count"],
                "credit_notes": _money(v["credit_notes"]),
            }
        )
        for key in totals:
            totals[key] += v[key]
        total_invoices += v["invoice_count"]
        current = _next_bucket(current, granularity)

    return {
        "from": from_date.isoformat(),
        "to": to_date.isoformat(),
        "granularity": granularity,
        "warehouse": {"id": warehouse.pk, "name": warehouse.name} if warehouse else None,
        "basis": BASIS,
        "points": points,
        "totals": {
            "revenue": _money(totals["revenue"]),
            "taxable": _money(totals["taxable"]),
            "tax": _money(totals["tax"]),
            "qty": _qty(totals["qty"]),
            "invoice_count": total_invoices,
            "credit_notes": _money(totals["credit_notes"]),
        },
        "enough_data": sum(1 for p in points if p["invoice_count"] > 0) >= 2,
    }


# --- Phase 1: margins and top movers -------------------------------------------------

MARGIN_BY = {
    "product": ("product_id", "product__name"),
    "customer": ("invoice__customer_id", "invoice__customer__name"),
    "category": ("product__catalogue_category_id", "product__catalogue_category__name"),
}
_NULL_KEY_NAMES = {"customer": "Walk-in customer", "category": "Uncategorised", "product": "Unknown"}
ZERO = Decimal(0)


def _warehouse_payload(warehouse):
    return {"id": warehouse.pk, "name": warehouse.name} if warehouse else None


def _pct(numerator, denominator):
    if not denominator:
        return None
    return str((Decimal(numerator) / Decimal(denominator) * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def _grouped_margin_rows(from_date, to_date, warehouse, id_field, name_field):
    return list(
        net_lines(from_date, to_date, warehouse)
        .values(id_field, name_field)
        .annotate(
            gross_taxable=Sum("taxable_value_snapshot"),
            reversed_taxable=Sum("cn_taxable"),
            gross_cogs=Sum("cogs_amount"),
            reversed_cogs=Sum("cn_cogs"),
            gross_qty=Sum(F("quantity") * F("conversion_factor"), output_field=QUANTITY_FIELD),  # base units
            reversed_qty=Sum("cn_qty"),
        )
        .order_by()
    )


def _figures(row):
    revenue = (row["gross_taxable"] or ZERO) - (row["reversed_taxable"] or ZERO)
    cogs = (row["gross_cogs"] or ZERO) - (row["reversed_cogs"] or ZERO)
    qty = (row["gross_qty"] or ZERO) - (row["reversed_qty"] or ZERO)
    return revenue, cogs, qty


def margins(from_date, to_date, by, sort, warehouse=None):
    id_field, name_field = MARGIN_BY[by]
    items = []
    total_revenue = total_cogs = ZERO
    for row in _grouped_margin_rows(from_date, to_date, warehouse, id_field, name_field):
        revenue, cogs, qty = _figures(row)
        if revenue == 0 and cogs == 0:
            continue
        key_id = row[id_field]
        name = row[name_field] if key_id is not None else _NULL_KEY_NAMES[by]
        margin = revenue - cogs
        total_revenue += revenue
        total_cogs += cogs
        items.append(
            {
                "name": name or "",
                "id": key_id,
                "revenue": revenue,
                "cogs": cogs,
                "margin": margin,
                "margin_pct": _pct(margin, revenue),
                "markup_pct": _pct(margin, cogs),
                "qty": qty,
                "_pct_sort": (margin / revenue * 100) if revenue else None,
            }
        )

    def sort_value(item):
        if sort == "margin_pct":
            # null percentages sort last in a descending order
            return item["_pct_sort"] if item["_pct_sort"] is not None else Decimal("-Infinity")
        return item[sort]

    items.sort(key=lambda item: item["name"])  # tie-break: name ascending
    items.sort(key=sort_value, reverse=True)  # stable, so ties keep name order

    total_margin = total_revenue - total_cogs
    return {
        "from": from_date.isoformat(),
        "to": to_date.isoformat(),
        "by": by,
        "sort": sort,
        "warehouse": _warehouse_payload(warehouse),
        "rows": [
            {
                "key": {"id": item["id"], "name": item["name"]},
                "revenue": _money(item["revenue"]),
                "cogs": _money(item["cogs"]),
                "margin": _money(item["margin"]),
                "margin_pct": item["margin_pct"],
                "markup_pct": item["markup_pct"],
                "qty": _qty(item["qty"]),
            }
            for item in items
        ],
        "totals": {
            "revenue": _money(total_revenue),
            "cogs": _money(total_cogs),
            "margin": _money(total_margin),
            "margin_pct": _pct(total_margin, total_revenue),
            "markup_pct": _pct(total_margin, total_cogs),
        },
    }


def top_movers(from_date, to_date, metric, limit, warehouse=None):
    products = []
    for row in _grouped_margin_rows(from_date, to_date, warehouse, "product_id", "product__name"):
        revenue, cogs, qty = _figures(row)
        products.append(
            {
                "id": row["product_id"],
                "name": row["product__name"] or "",
                "revenue": revenue,
                "qty": qty,
                "margin": revenue - cogs,
            }
        )
    for p in products:
        p["value"] = p[metric]
    products.sort(key=lambda p: p["name"])
    products.sort(key=lambda p: p["value"], reverse=True)

    positive = [p for p in products if p["value"] > 0]
    total = sum((p["value"] for p in positive), ZERO)
    # Compare raw values (not summed rounded shares) so equal-value ties can't fall short of 80%.
    running_value = ZERO
    reached = None
    for index, p in enumerate(positive, start=1):
        running_value += p["value"]
        p["share"] = p["value"] / total * 100
        p["cumulative"] = running_value / total * 100
        if reached is None and running_value * 100 >= total * 80:
            reached = index
    items_for_80 = reached if reached is not None else len(positive)

    money_metric = metric != "qty"
    rows = []
    for rank, p in enumerate(products[:limit], start=1):
        has_share = "share" in p
        rows.append(
            {
                "rank": rank,
                "product": {"id": p["id"], "name": p["name"]},
                "value": _money(p["value"]) if money_metric else _qty(p["value"]),
                "revenue": _money(p["revenue"]),
                "qty": _qty(p["qty"]),
                "margin": _money(p["margin"]),
                "share_pct": str(p["share"].quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)) if has_share else None,
                "cumulative_pct": str(p["cumulative"].quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)) if has_share else None,
            }
        )
    return {
        "from": from_date.isoformat(),
        "to": to_date.isoformat(),
        "metric": metric,
        "limit": limit,
        "warehouse": _warehouse_payload(warehouse),
        "rows": rows,
        "total": _money(total) if money_metric else _qty(total),
        "pareto": {"items_for_80pct": items_for_80, "total_items": len(positive)},
        "enough_data": len(positive) >= 3,
    }
