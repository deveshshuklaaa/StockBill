"""Per-customer insights payload (GET /api/analytics/customers/<id>/insights/).

All aggregation happens in the database. Query count is constant: 1 (orders) + 1 (payments)
+ 1 (mix) + 1 (trend) plus whatever the rfm.py helpers issue (independent of data size).
"""

from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import (
    Count,
    DateField,
    DecimalField,
    ExpressionWrapper,
    F,
    Func,
    IntegerField,
    Max,
    Min,
    OuterRef,
    Q,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce, Greatest, TruncMonth

from billing.models import Invoice, Payment, PaymentReversal

from . import rfm as rfm_module
from .queries import _money, _next_bucket, _pct, bucket_start, net_lines

TENTH = Decimal("0.1")
ZERO = Decimal(0)


def _tenth(value):
    return str(Decimal(value).quantize(TENTH, rounding=ROUND_HALF_UP))


def _iso(value):
    return value.isoformat() if value else None


def _orders(customer, as_of):
    window_start = as_of - timedelta(days=364)
    agg = Invoice.objects.filter(customer=customer, state=Invoice.STATE_POSTED).aggregate(
        total=Count("pk"),
        last_365=Count("pk", filter=Q(invoice_date__gte=window_start, invoice_date__lte=as_of)),
        first=Min("invoice_date"),
        last=Max("invoice_date"),
    )
    total = agg["total"]
    avg_between = None
    if total >= 2:
        avg_between = _tenth(Decimal((agg["last"] - agg["first"]).days) / (total - 1))
    return total, {
        "total": total,
        "last_365": agg["last_365"],
        "first_purchase": _iso(agg["first"]),
        "last_purchase": _iso(agg["last"]),
        "avg_days_between": avg_between,
    }


_MONEY = DecimalField(max_digits=14, decimal_places=2)
_reversed = (
    PaymentReversal.objects.filter(payment=OuterRef("pk"))
    .order_by()
    .values("payment")
    .annotate(total=Sum("amount"))
    .values("total")
)


def _payments(customer, as_of):
    window_start = as_of - timedelta(days=364)
    days_to_pay = Greatest(
        Func(
            F("payment_date"),
            F("invoice__invoice_date"),
            template="(%(expressions)s)",
            arg_joiner=" - ",  # date - date is an integer number of days in Postgres
            output_field=IntegerField(),
        ),
        Value(0),
        output_field=IntegerField(),
    )
    agg = (
        Payment.objects.filter(
            customer=customer,
            payment_date__gte=window_start,
            payment_date__lte=as_of,
            invoice__isnull=False,
            invoice__customer=customer,
            invoice__state=Invoice.STATE_POSTED,
            invoice__payment_type=Invoice.PAYMENT_TYPE_CREDIT,
        )
        # A reversed (e.g. bounced) payment only counts for what was not reversed.
        .annotate(
            days_to_pay=days_to_pay,
            net_amount=ExpressionWrapper(
                F("amount") - Coalesce(Subquery(_reversed), Value(Decimal("0.00")), output_field=_MONEY),
                output_field=_MONEY,
            ),
        )
        .filter(net_amount__gt=0)
        .aggregate(
            counted=Count("pk"),
            paid=Sum("net_amount"),
            weighted=Sum(
                ExpressionWrapper(
                    F("net_amount") * F("days_to_pay"),
                    output_field=DecimalField(max_digits=24, decimal_places=2),
                )
            ),
        )
    )
    average = None
    if agg["counted"] and agg["paid"]:
        average = _tenth(Decimal(agg["weighted"] or 0) / Decimal(agg["paid"]))
    return {"avg_days_to_pay": average, "payments_counted": agg["counted"]}


def _mix(customer, as_of):
    rows = (
        net_lines(as_of - timedelta(days=364), as_of)
        .filter(invoice__customer=customer)
        .values("invoice__payment_type")
        .annotate(
            gross=Sum("taxable_value_snapshot"),
            reversed_taxable=Sum("cn_taxable"),
            invoices=Count("invoice", distinct=True),
        )
    )
    mix = {
        Invoice.PAYMENT_TYPE_CASH: {"invoices": 0, "value": ZERO},
        Invoice.PAYMENT_TYPE_CREDIT: {"invoices": 0, "value": ZERO},
    }
    for row in rows:
        key = row["invoice__payment_type"]
        if key in mix:
            mix[key] = {
                "invoices": row["invoices"],
                "value": (row["gross"] or ZERO) - (row["reversed_taxable"] or ZERO),
            }
    cash, credit = mix[Invoice.PAYMENT_TYPE_CASH], mix[Invoice.PAYMENT_TYPE_CREDIT]
    return {
        "cash": {"invoices": cash["invoices"], "value": _money(cash["value"])},
        "credit": {"invoices": credit["invoices"], "value": _money(credit["value"])},
        "credit_share_pct": _pct(credit["value"], cash["value"] + credit["value"]),
    }


def _trend(customer, as_of):
    current = bucket_start(as_of, "month")
    months = [current]
    for _ in range(11):
        previous = months[0] - timedelta(days=1)
        months.insert(0, previous.replace(day=1))
    rows = (
        net_lines(months[0], as_of)
        .filter(invoice__customer=customer)
        .annotate(period=TruncMonth("invoice__invoice_date", output_field=DateField()))
        .values("period")
        .annotate(gross=Sum("taxable_value_snapshot"), reversed_taxable=Sum("cn_taxable"))
    )
    by_period = {}
    for row in rows:
        period = row["period"]
        by_period[period.date() if hasattr(period, "date") else period] = (
            (row["gross"] or ZERO) - (row["reversed_taxable"] or ZERO)
        )
    return [{"period": month.isoformat(), "value": _money(by_period.get(month, ZERO))} for month in months]


def customer_insights(customer, as_of: date) -> dict:
    total_orders, orders = _orders(customer, as_of)
    risk = rfm_module.customer_risk(customer.pk, as_of, 8, 50)
    return {
        "as_of": as_of.isoformat(),
        "customer": {
            "id": customer.pk,
            "name": customer.name,
            "credit_days": customer.credit_days,
            "is_active": customer.is_active,
        },
        "orders": orders,
        "payments": _payments(customer, as_of),
        "mix": _mix(customer, as_of),
        "trend": _trend(customer, as_of),
        "rfm": rfm_module.customer_rfm(customer.pk, as_of, 365),
        "at_risk": {
            "status": risk["status"],
            "order_drop_pct": risk.get("order_drop_pct"),
            "value_drop_pct": risk.get("value_drop_pct"),
            "reasons": list(risk.get("reasons") or []),
        },
        "enough_data": total_orders >= 3,
    }
