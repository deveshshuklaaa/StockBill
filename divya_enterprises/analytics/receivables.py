"""Receivables aging: open items per customer, FIFO-applied credits, age buckets.

Pure query/compute code (no request). Amounts are aggregated in the database; only the
FIFO walk over open items runs in Python. The open items are built so that, per customer,
they sum to ``Customer.outstanding_balance`` exactly:

  opening + POSTED invoices + debit notes - payments + payment reversals - credit notes
"""
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import DecimalField, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce, TruncDate
from django.utils import timezone

from billing.models import CreditNote, DebitNote, Invoice, Payment, PaymentReversal
from customers.models import Customer

ZERO = Decimal("0.00")
_MONEY = DecimalField(max_digits=16, decimal_places=2)
_BUCKETS = ("0-30", "31-60", "61-90", "90+")


def _money(value):
    return str(Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _bucket_key(age_days):
    if age_days <= 30:
        return "0-30"
    if age_days <= 60:
        return "31-60"
    if age_days <= 90:
        return "61-90"
    return "90+"


def _customer_balance_total():
    """Sum of Customer.outstanding_balance over all customers, via grouped aggregates that
    mirror that property (independent of the open-item walk above)."""

    def total(qs, field):
        return qs.order_by().aggregate(t=Sum(field))["t"] or ZERO

    return (
        total(Customer.objects.all(), "opening_balance")
        + total(Invoice.objects.filter(state=Invoice.STATE_POSTED, customer__isnull=False), "total_amount")
        + total(DebitNote.objects.all(), "amount")
        - total(Payment.objects.filter(customer__isnull=False), "amount")
        + total(PaymentReversal.objects.filter(payment__customer__isnull=False), "amount")
        - total(CreditNote.objects.filter(original_invoice__customer__isnull=False), "total_amount")
    )


def receivables_aging(dso_days=90, today=None):
    today = today or timezone.localdate()
    posted = Invoice.STATE_POSTED

    # Per-invoice net value of POSTED invoices (payments counted only when they belong to the
    # invoice's own customer, matching how outstanding_balance attributes payments).
    paid = Payment.objects.filter(invoice=OuterRef("pk"), customer_id=OuterRef("customer_id"))
    reversed_ = PaymentReversal.objects.filter(
        payment__invoice=OuterRef("pk"), payment__customer_id=OuterRef("customer_id")
    )
    credited = CreditNote.objects.filter(original_invoice=OuterRef("pk"))

    def sub(qs, field, group):
        return Coalesce(
            Subquery(qs.order_by().values(group).annotate(_s=Sum(field)).values("_s")[:1], output_field=_MONEY),
            Value(ZERO),
            output_field=_MONEY,
        )

    invoices = list(
        Invoice.objects.filter(state=posted, customer__isnull=False)
        .annotate(
            paid_amt=sub(paid, "amount", "invoice_id"),
            reversed_amt=sub(reversed_, "amount", "payment__invoice_id"),
            credited_amt=sub(credited, "total_amount", "original_invoice_id"),
        )
        .order_by()
        .values_list("id", "customer_id", "invoice_date", "total_amount", "paid_amt", "reversed_amt", "credited_amt")
    )

    # Payments not linked to a POSTED invoice of the same customer: credits (undated for FIFO).
    linked = Q(invoice__state=posted, invoice__customer_id=F("customer_id"))
    unlinked_payments = dict(
        Payment.objects.filter(customer__isnull=False)
        .exclude(linked)
        .order_by()
        .values("customer_id")
        .annotate(t=Sum("amount"))
        .values_list("customer_id", "t")
    )
    # Reversals of those payments are dated debit items.
    unlinked_reversals = (
        PaymentReversal.objects.filter(payment__customer__isnull=False)
        .exclude(Q(payment__invoice__state=posted, payment__invoice__customer_id=F("payment__customer_id")))
        .annotate(d=TruncDate("created_at"))
        .order_by()
        .values("payment__customer_id", "d")
        .annotate(t=Sum("amount"))
        .values_list("payment__customer_id", "d", "t")
    )
    # Credit notes on the customer's non-POSTED invoices: credits.
    stray_credit_notes = dict(
        CreditNote.objects.filter(original_invoice__customer__isnull=False)
        .exclude(original_invoice__state=posted)
        .order_by()
        .values("original_invoice__customer_id")
        .annotate(t=Sum("total_amount"))
        .values_list("original_invoice__customer_id", "t")
    )
    debit_notes = (
        DebitNote.objects.annotate(d=TruncDate("created_at"))
        .order_by()
        .values("customer_id", "d")
        .annotate(t=Sum("amount"))
        .values_list("customer_id", "d", "t")
    )

    # Debit items per customer: (sort_key, date_or_None, amount); credits: running sum.
    debits = {}
    credits = {}

    def add_debit(cid, order, date, amount):
        if amount > 0:
            debits.setdefault(cid, []).append((order, date, amount))
        elif amount < 0:
            credits[cid] = credits.get(cid, ZERO) - amount

    def add_credit(cid, amount):
        if amount:
            credits[cid] = credits.get(cid, ZERO) + amount

    # FIFO order is by date first (oldest debit of any kind first); kind and id only break ties.
    for inv_id, cid, inv_date, total, p, r, c in invoices:
        add_debit(cid, (inv_date, 1, inv_id), inv_date, total - p + r - c)
    for cid, d, t in debit_notes:
        add_debit(cid, (d, 2, 0), d, t)
    for cid, d, t in unlinked_reversals:
        add_debit(cid, (d, 3, 0), d, t)
    for cid, t in unlinked_payments.items():
        add_credit(cid, t)
    for cid, t in stray_credit_notes.items():
        add_credit(cid, t)

    customers = list(
        Customer.objects.order_by().values("id", "name", "credit_limit", "credit_days", "opening_balance")
    )

    bucket_totals = {key: ZERO for key in ("opening",) + _BUCKETS}
    rows = []
    total_outstanding = ZERO
    total_overdue = ZERO
    advances = ZERO

    for cust in customers:
        cid = cust["id"]
        opening = cust["opening_balance"]
        pool = credits.get(cid, ZERO)
        items = []  # (order, date, amount) with opening first
        if opening > 0:
            items.append(((0,), None, opening))
        elif opening < 0:
            pool -= opening
        items.extend(sorted(debits.get(cid, [])))

        remaining = []
        for order, date, amt in items:
            if pool > 0:
                used = min(pool, amt)
                pool -= used
                amt -= used
            if amt > 0:
                remaining.append((date, amt))
        net = sum((amt for _, amt in remaining), ZERO)
        if net <= 0:
            advances += pool
            continue

        credit_days = cust["credit_days"]
        parts = {key: ZERO for key in ("opening",) + _BUCKETS}
        overdue = ZERO
        oldest = None
        for date, amt in remaining:
            if date is None:
                parts["opening"] += amt
                continue
            age = (today - date).days
            parts[_bucket_key(age)] += amt
            if credit_days > 0 and age > credit_days:
                overdue += amt
            if oldest is None or date < oldest:
                oldest = date
        for key, val in parts.items():
            bucket_totals[key] += val
        total_outstanding += net
        if credit_days > 0:
            total_overdue += overdue
        limit = cust["credit_limit"]
        rows.append(
            {
                "id": cid,
                "name": cust["name"],
                "credit_limit": _money(limit),
                "credit_days": credit_days,
                "opening": _money(parts["opening"]),
                "b0_30": _money(parts["0-30"]),
                "b31_60": _money(parts["31-60"]),
                "b61_90": _money(parts["61-90"]),
                "b90_plus": _money(parts["90+"]),
                "total": _money(net),
                "overdue": _money(overdue) if credit_days > 0 else None,
                "oldest_open_date": oldest.isoformat() if oldest else None,
                "over_limit": bool(limit > 0 and net > limit),
                "_net": net,
            }
        )

    rows.sort(key=lambda row: (-row["_net"], row["name"], row["id"]))
    for row in rows:
        del row["_net"]

    # DSO: credit sales in (today - dso_days, today], net of credit notes on them.
    window = Invoice.objects.filter(
        state=posted,
        payment_type=Invoice.PAYMENT_TYPE_CREDIT,
        invoice_date__gt=today - timedelta(days=dso_days),
        invoice_date__lte=today,
    )
    gross_sales = window.aggregate(t=Sum("total_amount"))["t"] or ZERO
    window_credits = (
        CreditNote.objects.filter(original_invoice__in=window.values("pk")).aggregate(t=Sum("total_amount"))["t"]
        or ZERO
    )
    credit_sales = gross_sales - window_credits
    if credit_sales > 0:
        value = (total_outstanding / credit_sales * dso_days).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
        dso_value = str(value)
    else:
        dso_value = None

    aging_net = total_outstanding - advances
    balance_total = _customer_balance_total()
    return {
        "as_of": today.isoformat(),
        "buckets": [{"key": key, "amount": _money(bucket_totals[key])} for key in ("opening",) + _BUCKETS],
        "total_outstanding": _money(total_outstanding),
        "total_overdue": _money(total_overdue),
        "advances": _money(advances),
        "customers": rows,
        "dso": {"days": dso_days, "value": dso_value, "credit_sales": _money(credit_sales)},
        "check": {
            "customer_balance_total": _money(balance_total),
            "aging_net_total": _money(aging_net),
            "difference": _money(aging_net - balance_total),
        },
    }
