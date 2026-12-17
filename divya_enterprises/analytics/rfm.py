"""Customer RFM scoring and the "buying less than usual" (at-risk) rule.

Pure, read-only functions (contract: analytics/API.md, "Python contract"). All aggregation runs in
the database with a constant number of grouped queries; ranking, segmenting and drop percentages
are done in Python over the per-customer rows, using exact integer/Fraction arithmetic.
"""

from collections import Counter
from datetime import date, timedelta
from fractions import Fraction

from django.db.models import Count, Max, Min, Q, Sum

from billing.models import Invoice

from .queries import net_lines

SEGMENT_ORDER = ("champion", "regular", "at_risk", "occasional", "dormant")
DORMANT_AFTER_DAYS = 180
BASELINE_DAYS = 182
MIN_HISTORY_DAYS = 84
MIN_BASELINE_ORDERS = 3
RFM_MIN_CUSTOMERS = 5


# --- formatting helpers (exact, half-up away from zero) --------------------------------


def _round_half_up(value, places):
    """Fraction -> int scaled by 10**places, rounding half away from zero."""
    scaled = Fraction(value) * (10**places)
    magnitude = abs(scaled)
    rounded = (magnitude.numerator * 2 + magnitude.denominator) // (magnitude.denominator * 2)
    return -rounded if scaled < 0 else rounded


def _fmt(value, places):
    n = _round_half_up(value, places)
    sign = "-" if n < 0 else ""
    digits = str(abs(n)).rjust(places + 1, "0")
    return f"{sign}{digits[:-places]}.{digits[-places:]}" if places else f"{sign}{digits}"


def _money(value):
    return _fmt(Fraction(value), 2)


def _dec_fraction(value):
    return Fraction(value) if value is not None else Fraction(0)


# --- data loading ------------------------------------------------------------------------


def _scored_customers():
    """{customer_id: {"name", "first", "last"}} for active customers with a POSTED invoice."""
    rows = (
        Invoice.objects.filter(
            state=Invoice.STATE_POSTED, customer__isnull=False, customer__is_active=True
        )
        .values("customer_id", "customer__name")
        .annotate(first=Min("invoice_date"), last=Max("invoice_date"))
        .order_by()
    )
    return {
        r["customer_id"]: {"name": r["customer__name"] or "", "first": r["first"], "last": r["last"]}
        for r in rows
    }


def _window_figures(from_date, to_date):
    """{customer_id: (orders, net taxable value Fraction)} for POSTED invoices in the window."""
    rows = (
        net_lines(from_date, to_date)
        .filter(invoice__customer__isnull=False)
        .values("invoice__customer_id")
        .annotate(
            orders=Count("invoice_id", distinct=True),
            gross=Sum("taxable_value_snapshot"),
            reversed_=Sum("cn_taxable"),
        )
        .order_by()
    )
    return {
        r["invoice__customer_id"]: (
            r["orders"],
            _dec_fraction(r["gross"]) - _dec_fraction(r["reversed_"]),
        )
        for r in rows
    }


# --- RFM ----------------------------------------------------------------------------------


def _scores(values, larger_is_worse):
    """Mid-rank percentile score 1..5 per key. p = (worse + equal/2)/n, score = min(5, floor(5p)+1)."""
    n = len(values)
    counts = Counter(values.values())
    ordered = sorted(counts, reverse=larger_is_worse)  # worst first
    worse_before = {}
    running = 0
    for value in ordered:
        worse_before[value] = running
        running += counts[value]
    result = {}
    for key, value in values.items():
        numerator = 2 * worse_before[value] + counts[value]  # p = numerator / (2n)
        result[key] = min(5, (5 * numerator) // (2 * n) + 1)
    return result


def _segment(recency, r, f, m):
    if recency > DORMANT_AFTER_DAYS:
        return "dormant"
    if r <= 2 and (f >= 4 or m >= 4):
        return "at_risk"
    if r >= 4 and f >= 4 and m >= 4:
        return "champion"
    if r >= 3 and f >= 3:
        return "regular"
    return "occasional"


def _rfm_rows(as_of, days):
    """Internal rows (with exact monetary Fraction) for every scored customer."""
    customers = _scored_customers()
    if not customers:
        return []
    figures = _window_figures(as_of - timedelta(days=days - 1), as_of)
    # An invoice dated after as_of (future-dated) counts as "today", never a negative recency.
    recency = {cid: max(0, (as_of - c["last"]).days) for cid, c in customers.items()}
    frequency = {cid: figures.get(cid, (0, Fraction(0)))[0] for cid in customers}
    monetary = {cid: figures.get(cid, (0, Fraction(0)))[1] for cid in customers}
    r_scores = _scores(recency, larger_is_worse=True)
    f_scores = _scores(frequency, larger_is_worse=False)
    m_scores = _scores(monetary, larger_is_worse=False)
    rows = []
    for cid, c in customers.items():
        r, f, m = r_scores[cid], f_scores[cid], m_scores[cid]
        rows.append(
            {
                "id": cid,
                "name": c["name"],
                "last": c["last"],
                "recency": recency[cid],
                "frequency": frequency[cid],
                "monetary": monetary[cid],
                "r": r,
                "f": f,
                "m": m,
                "segment": _segment(recency[cid], r, f, m),
            }
        )
    return rows


def _public_row(row):
    return {
        "last_purchase": row["last"].isoformat(),
        "recency_days": row["recency"],
        "frequency": row["frequency"],
        "monetary": _money(row["monetary"]),
        "r": row["r"],
        "f": row["f"],
        "m": row["m"],
        "segment": row["segment"],
    }


def rfm(as_of: date, days: int) -> dict:
    rows = _rfm_rows(as_of, days)
    rows.sort(key=lambda x: (x["name"].casefold(), x["id"]))
    rows.sort(key=lambda x: x["monetary"], reverse=True)
    rows.sort(key=lambda x: SEGMENT_ORDER.index(x["segment"]))
    segments = {name: 0 for name in SEGMENT_ORDER}
    for row in rows:
        segments[row["segment"]] += 1
    return {
        "as_of": as_of.isoformat(),
        "days": days,
        "rows": [
            {"customer": {"id": r["id"], "name": r["name"]}, **_public_row(r)} for r in rows
        ],
        "segments": segments,
        "totals": {"customers": len(rows)},
        "enough_data": len(rows) >= RFM_MIN_CUSTOMERS,
    }


def customer_rfm(customer_id: int, as_of: date, days: int = 365) -> dict | None:
    for row in _rfm_rows(as_of, days):
        if row["id"] == customer_id:
            return _public_row(row)
    return None


# --- at risk ------------------------------------------------------------------------------


def _drop(recent_rate, baseline_rate):
    """(1 - recent/baseline) * 100 as a Fraction, or None when the baseline rate is <= 0."""
    if baseline_rate is None or baseline_rate <= 0:
        return None
    return (1 - recent_rate / baseline_rate) * 100


def _risk_rows(as_of, recent_weeks, drop_pct):
    """Evaluate every scored customer; returns (list of per-customer dicts, recent_from)."""
    recent_from = as_of - timedelta(days=7 * recent_weeks - 1)
    baseline_from = recent_from - timedelta(days=BASELINE_DAYS)
    baseline_to = recent_from - timedelta(days=1)
    customers = _scored_customers()
    if not customers:
        return [], recent_from

    in_recent = Q(invoice__invoice_date__gte=recent_from)
    in_baseline = Q(invoice__invoice_date__lt=recent_from)
    agg = {
        r["invoice__customer_id"]: r
        for r in net_lines(baseline_from, as_of)
        .filter(invoice__customer__isnull=False)
        .values("invoice__customer_id")
        .annotate(
            b_orders=Count("invoice_id", distinct=True, filter=in_baseline),
            b_gross=Sum("taxable_value_snapshot", filter=in_baseline),
            b_rev=Sum("cn_taxable", filter=in_baseline),
            r_orders=Count("invoice_id", distinct=True, filter=in_recent),
            r_gross=Sum("taxable_value_snapshot", filter=in_recent),
            r_rev=Sum("cn_taxable", filter=in_recent),
        )
        .order_by()
    }

    out = []
    for cid, c in customers.items():
        a = agg.get(cid)
        b_orders = a["b_orders"] if a else 0
        r_orders = a["r_orders"] if a else 0
        b_value = (_dec_fraction(a["b_gross"]) - _dec_fraction(a["b_rev"])) if a else Fraction(0)
        r_value = (_dec_fraction(a["r_gross"]) - _dec_fraction(a["r_rev"])) if a else Fraction(0)

        first = c["first"]
        b_days = max(0, (recent_from - max(baseline_from, first)).days)
        b_weeks = Fraction(b_days, 7)
        r_weeks = Fraction(recent_weeks)

        b_order_rate = Fraction(b_orders) / b_weeks if b_weeks else None
        b_value_rate = b_value / b_weeks if b_weeks else None
        r_order_rate = Fraction(r_orders) / r_weeks
        r_value_rate = r_value / r_weeks

        if first > recent_from - timedelta(days=MIN_HISTORY_DAYS) or b_orders < MIN_BASELINE_ORDERS:
            status, order_drop, value_drop, reasons = "building_baseline", None, None, []
        else:
            order_drop = _drop(r_order_rate, b_order_rate)
            value_drop = _drop(r_value_rate, b_value_rate)
            reasons = []
            if order_drop is not None and order_drop >= drop_pct:
                reasons.append("orders")
            if value_drop is not None and value_drop >= drop_pct:
                reasons.append("value")
            status = "at_risk" if reasons else "ok"

        out.append(
            {
                "id": cid,
                "name": c["name"],
                "last": c["last"],
                "status": status,
                "order_drop": order_drop,
                "value_drop": value_drop,
                "reasons": reasons,
                "b_weeks": b_weeks,
                "b_orders": b_orders,
                "b_order_rate": b_order_rate,
                "b_value_rate": b_value_rate,
                "r_orders": r_orders,
                "r_order_rate": r_order_rate,
                "r_value_rate": r_value_rate,
            }
        )
    return out, recent_from


def _opt_fmt(value, places):
    return None if value is None else _fmt(value, places)


def at_risk(as_of: date, recent_weeks: int, drop_pct: int) -> dict:
    results, recent_from = _risk_rows(as_of, recent_weeks, drop_pct)
    baseline_from = recent_from - timedelta(days=BASELINE_DAYS)
    counts = {"at_risk": 0, "ok": 0, "building_baseline": 0}
    for res in results:
        counts[res["status"]] += 1

    flagged = [res for res in results if res["status"] == "at_risk"]
    flagged.sort(key=lambda x: (x["name"].casefold(), x["id"]))
    flagged.sort(key=lambda x: x["b_value_rate"], reverse=True)

    shop_first = Invoice.objects.filter(state=Invoice.STATE_POSTED).aggregate(
        first=Min("invoice_date")
    )["first"]
    enough = shop_first is not None and shop_first <= recent_from - timedelta(days=MIN_HISTORY_DAYS)

    return {
        "as_of": as_of.isoformat(),
        "recent_weeks": recent_weeks,
        "drop_pct": drop_pct,
        "recent": {"from": recent_from.isoformat(), "to": as_of.isoformat()},
        "baseline": {
            "from": baseline_from.isoformat(),
            "to": (recent_from - timedelta(days=1)).isoformat(),
        },
        "rows": [
            {
                "customer": {"id": res["id"], "name": res["name"]},
                "last_purchase": res["last"].isoformat(),
                "days_since_last": max(0, (as_of - res["last"]).days),
                "baseline": {
                    "weeks": _fmt(res["b_weeks"], 1),
                    "orders": res["b_orders"],
                    "orders_per_week": _opt_fmt(res["b_order_rate"], 2),
                    "value_per_week": _opt_fmt(res["b_value_rate"], 2),
                },
                "recent": {
                    "orders": res["r_orders"],
                    "orders_per_week": _fmt(res["r_order_rate"], 2),
                    "value_per_week": _fmt(res["r_value_rate"], 2),
                },
                "order_drop_pct": _opt_fmt(res["order_drop"], 1),
                "value_drop_pct": _opt_fmt(res["value_drop"], 1),
                "reasons": res["reasons"],
            }
            for res in flagged
        ],
        "counts": counts,
        "enough_data": enough,
    }


def customer_risk(
    customer_id: int, as_of: date, recent_weeks: int = 8, drop_pct: int = 50
) -> dict:
    for res in _risk_rows(as_of, recent_weeks, drop_pct)[0]:
        if res["id"] == customer_id:
            if res["status"] in ("at_risk", "ok"):
                return {
                    "status": res["status"],
                    "order_drop_pct": _opt_fmt(res["order_drop"], 1),
                    "value_drop_pct": _opt_fmt(res["value_drop"], 1),
                    "reasons": res["reasons"],
                }
            return {
                "status": res["status"],
                "order_drop_pct": None,
                "value_drop_pct": None,
                "reasons": [],
            }
    return {"status": "not_scored", "order_drop_pct": None, "value_drop_pct": None, "reasons": []}
