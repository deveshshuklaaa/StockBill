"""Credit-risk score for one customer (display only; nothing in billing reads it).

See API.md "Phase 4 endpoints (credit-risk score)". Amounts are aggregated per item in the
database (a constant number of queries); only the settlement walk over that one customer's
items runs in Python.
"""
import heapq
from datetime import date as date_cls
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import DecimalField, OuterRef, Subquery, Sum, Value
from django.db.models.functions import Coalesce, TruncDate
from django.utils import timezone

from billing.models import CreditNote, DebitNote, Invoice, Payment, PaymentReversal

ZERO = Decimal("0")
ONE = Decimal("1")
DEFAULT_TERMS_DAYS = 30
MIN_SCORED_INVOICES = 3
WINDOW_DAYS = 364
HIGH_AT = 60
MEDIUM_AT = 35
FORMULA = "score = 100 × cube root(exposure × overdue × delay); high ≥ 60, medium 35–59, low < 35"

_MONEY = DecimalField(max_digits=16, decimal_places=2)
_EPOCH = date_cls.min  # "dated before everything"

# Debit kinds, in tie-break order.
_K_OPENING, _K_INVOICE, _K_DEBIT_NOTE = 0, 1, 2


def _q(value, places):
    return Decimal(value).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)


def _money(value):
    return str(_q(value, 2))


def _sum_sub(qs, field, group):
    return Coalesce(
        Subquery(qs.order_by().values(group).annotate(_s=Sum(field)).values("_s")[:1], output_field=_MONEY),
        Value(Decimal("0.00")),
        output_field=_MONEY,
    )


def _inr(amount):
    """en-IN grouping (12,34,567), paise only when non-zero."""
    amount = _q(amount, 2)
    sign = "-" if amount < 0 else ""
    whole, _, paise = f"{abs(amount):.2f}".partition(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts + [tail])
    return f"{sign}{whole}" + (f".{paise}" if paise != "00" else "")


def _score(product):
    """round-half-up(100 * cbrt(product)), exact: the largest s with (s - 1/2)^3 <= 1e6 * product."""
    limit = product * 8_000_000
    for s in range(100, 0, -1):
        if (2 * s - 1) ** 3 <= limit:
            return s
    return 0


def _band(score):
    if score is None:
        return "unknown"
    if score >= HIGH_AT:
        return "high"
    if score >= MEDIUM_AT:
        return "medium"
    return "low"


def _load(customer):
    """Five queries. Returns plain tuples for the walk."""
    posted = Invoice.STATE_POSTED
    credited = CreditNote.objects.filter(original_invoice=OuterRef("pk"))
    invoices = list(
        Invoice.objects.filter(customer=customer, state=posted)
        .annotate(credited_amt=_sum_sub(credited, "total_amount", "original_invoice_id"))
        .order_by()
        .values_list("id", "invoice_date", "payment_type", "total_amount", "credited_amt")
    )
    reversed_ = PaymentReversal.objects.filter(payment=OuterRef("pk"))
    payments = list(
        Payment.objects.filter(customer=customer)
        .annotate(reversed_amt=_sum_sub(reversed_, "amount", "payment_id"))
        .order_by()
        .values_list("id", "invoice_id", "payment_date", "amount", "reversed_amt")
    )
    stray_credit_notes = list(
        CreditNote.objects.filter(original_invoice__customer=customer)
        .exclude(original_invoice__state=posted)
        .annotate(d=TruncDate("created_at"))
        .order_by()
        .values_list("id", "d", "total_amount")
    )
    debit_notes = list(
        DebitNote.objects.filter(customer=customer)
        .annotate(d=TruncDate("created_at"))
        .order_by()
        .values_list("id", "d", "amount")
    )
    return invoices, payments, stray_credit_notes, debit_notes


def _walk(customer, invoices, payments, stray_credit_notes, debit_notes, today):
    """Return {invoice_id: settled_date or None} and each invoice's net value.

    Event order: by date; on the same date debits before credits; ties among debits by kind
    (opening < invoice < debit note) then id; credits by (own-invoice payment, other credit) then id.
    Events dated after ``today`` are treated as dated today, so the walk agrees with
    ``Customer.outstanding_balance`` (which counts them). A payment linked to an invoice dated later than the
    payment applies on the invoice date (it cannot settle a bill that does not exist yet).
    """
    open_items = {}  # key -> [date, kind, id, remaining]
    values = {}  # invoice id -> net value V
    inv_date = {}
    for inv_id, inv_dt, _ptype, total, credited in invoices:
        values[inv_id] = total - credited
        inv_date[inv_id] = inv_dt

    events = []  # (date, phase, sub_kind, id, payload)
    opening = customer.opening_balance
    if opening > 0:
        events.append((_EPOCH, 0, _K_OPENING, 0, ("debit", opening)))
    elif opening < 0:
        events.append((_EPOCH, 1, 1, 0, ("pool", -opening)))
    for inv_id, inv_dt, _ptype, _total, _credited in invoices:
        v = values[inv_id]
        events.append((inv_dt, 0, _K_INVOICE, inv_id, ("debit", v if v > 0 else ZERO)))
        if v < 0:  # credit notes above the bill: the excess is an on-account credit, as in outstanding_balance
            events.append((inv_dt, 1, 2, inv_id, ("pool", -v)))
    for dn_id, d, amount in debit_notes:
        events.append((d, 0, _K_DEBIT_NOTE, dn_id, ("debit", amount)))
    for pay_id, inv_id, pay_date, amount, reversed_amt in payments:
        net = amount - reversed_amt
        if net <= 0:
            continue
        if inv_id in values:
            events.append((max(pay_date, inv_date[inv_id]), 1, 0, pay_id, ("invoice_payment", inv_id, net)))
        else:
            events.append((pay_date, 1, 1, pay_id, ("pool", net)))
    for cn_id, d, amount in stray_credit_notes:
        events.append((d, 1, 2, cn_id, ("pool", amount)))
    events = [(min(e[0], today), *e[1:]) for e in events]
    events.sort(key=lambda e: e[:4])

    settled = {}
    pool = ZERO
    heap = []  # (date, kind, id, key) of every debit opened; stale entries are skipped in drain

    def reduce(key, amount, on):
        item = open_items[key]
        used = min(item[3], amount)
        item[3] -= used
        if item[3] <= 0:
            del open_items[key]
            if item[1] == _K_INVOICE:
                settled[item[2]] = on
        return amount - used

    def drain(on):
        nonlocal pool
        while pool > 0 and heap:
            key = heap[0][3]
            if key not in open_items:  # settled earlier, e.g. by its own linked payment
                heapq.heappop(heap)
                continue
            pool = reduce(key, pool, on)

    for ev_date, _phase, kind, ev_id, payload in events:
        if payload[0] == "debit":
            amount = payload[1]
            key = (kind, ev_id)
            open_items[key] = [ev_date, kind, ev_id, amount]
            if amount <= 0:
                del open_items[key]
                if kind == _K_INVOICE:
                    settled[ev_id] = ev_date
            else:
                heapq.heappush(heap, (ev_date, kind, ev_id, key))
            drain(ev_date)
        elif payload[0] == "invoice_payment":
            key = (_K_INVOICE, payload[1])
            excess = payload[2]
            if key in open_items:
                excess = reduce(key, excess, ev_date)
            pool += excess
            drain(ev_date)
        else:
            pool += payload[1]
            drain(ev_date)
    return values, settled


def credit_risk(customer, today=None):
    today = today or timezone.localdate()
    terms_days = customer.credit_days if customer.credit_days > 0 else DEFAULT_TERMS_DAYS
    terms_source = "customer" if customer.credit_days > 0 else "default"

    invoices, payments, stray_credit_notes, debit_notes = _load(customer)
    values, settled = _walk(customer, invoices, payments, stray_credit_notes, debit_notes, today)

    window_start = today - timedelta(days=WINDOW_DAYS)
    scored = [
        (inv_id, inv_dt, values[inv_id])
        for inv_id, inv_dt, ptype, _total, _credited in invoices
        if ptype == Invoice.PAYMENT_TYPE_CREDIT and window_start <= inv_dt <= today and values[inv_id] > 0
    ]

    due_count = late_count = 0
    due_value = late_value = ZERO
    weighted_days = total_value = ZERO
    for inv_id, inv_dt, v in scored:
        settled_on = settled.get(inv_id)
        due_date = inv_dt + timedelta(days=terms_days)
        if due_date <= today:
            due_count += 1
            due_value += v
            if settled_on is None or settled_on > due_date:
                late_count += 1
                late_value += v
        days = max((((settled_on or today) - inv_dt).days), 0)
        weighted_days += v * days
        total_value += v

    overdue_rate = (late_value / due_value) if due_value > 0 else None
    avg_days = (weighted_days / total_value) if total_value > 0 else None

    outstanding = customer.outstanding_balance
    limit = customer.credit_limit
    if limit > 0:
        exposure = min(max(outstanding, ZERO) / limit, ONE)
        exposure_source = "limit"
    else:
        exposure = Decimal("0.5") if outstanding > 0 else ZERO
        exposure_source = "no_limit"
    delay = min(avg_days / (2 * terms_days), ONE) if avg_days is not None else None

    enough = len(scored) >= MIN_SCORED_INVOICES and overdue_rate is not None
    score = _score(exposure * overdue_rate * delay) if enough else None
    band = _band(score)

    reasons = []
    if not enough:
        if len(scored) < MIN_SCORED_INVOICES:
            reasons.append("Fewer than 3 credit bills in the last year.")
        else:
            reasons.append("No credit bill has reached its due date yet.")
    if exposure > 0:
        if exposure_source == "limit":
            reasons.append(f"Owes {int(_q(exposure * 100, 0))}% of the credit limit.")
        else:
            reasons.append(f"No credit limit set; owes ₹{_inr(outstanding)}.")
    if overdue_rate is not None and overdue_rate > 0:
        reasons.append(f"{late_count} of the last {due_count} credit bills were paid late or are still open.")
    if delay is not None and delay > 0:
        reasons.append(f"Takes {int(_q(avg_days, 0))} days on average to settle; terms are {terms_days} days.")

    return {
        "customer": {
            "id": customer.id,
            "name": customer.name,
            "credit_limit": _money(limit),
            "credit_days": customer.credit_days,
        },
        "as_of": today.isoformat(),
        "score": score,
        "band": band,
        "enough_data": enough,
        "factors": {
            "exposure": {
                "value": str(_q(exposure, 3)),
                "outstanding": _money(outstanding),
                "credit_limit": _money(limit),
                "source": exposure_source,
            },
            "overdue": {
                "value": str(_q(overdue_rate, 3)) if overdue_rate is not None else None,
                "invoices_due": due_count,
                "late_or_open": late_count,
                "due_value": _money(due_value),
                "late_value": _money(late_value),
            },
            "delay": {
                "value": str(_q(delay, 3)) if delay is not None else None,
                "avg_days_to_settle": str(_q(avg_days, 1)) if avg_days is not None else None,
                "terms_days": terms_days,
                "terms_source": terms_source,
            },
        },
        "scored_invoices": len(scored),
        "reasons": reasons,
        "formula": FORMULA,
    }


def credit_risk_band(customer, today=None):
    return credit_risk(customer, today)["band"]
