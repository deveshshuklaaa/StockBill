"""Read-only analytics queries. Pure functions: no request objects, no writes."""

from datetime import date, timedelta
from decimal import Decimal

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


def sales_trend(from_date, to_date, granularity, warehouse=None):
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

    rows = (
        lines.annotate(
            cn_line_total=_credit_note_sum("line_total", MONEY_FIELD),
            cn_tax=_credit_note_sum("tax_amount", MONEY_FIELD),
            cn_qty=_credit_note_sum("quantity", QUANTITY_FIELD),
            cn_taxable=_credit_note_sum(
                ExpressionWrapper(F("line_total") - F("tax_amount"), output_field=MONEY_FIELD),
                MONEY_FIELD,
            ),
            period=_TRUNC[granularity]("invoice__invoice_date", output_field=DateField()),
        )
        .values("period")
        .annotate(
            gross=Sum("line_total"),
            gross_taxable=Sum("taxable_value_snapshot"),
            gross_tax=Sum("tax_amount"),
            gross_qty=Sum("quantity"),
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
