"""Unusual-entry detection ("smart rules"): price, quantity and order-size outliers.

Quartiles, fences and every comparison run in PostgreSQL (percentile_cont inside CTEs, as one
parameterised statement per rule); Python only formats the rows it gets back. The number of
queries is constant: one per rule (counts always cover all three) plus one for the `checked` / `enough_data` figures.
"""

from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db import connection

from billing.models import Invoice, InvoiceLineItem
from customers.models import Customer
from inventory.models import Product

FLAG_TYPES = ("price", "quantity", "order_size")
MAX_FLAGS = 200
BASELINE_DAYS = 364
MIN_BASELINE = 5

_T = {
    "inv": Invoice._meta.db_table,
    "line": InvoiceLineItem._meta.db_table,
    "prod": Product._meta.db_table,
    "cust": Customer._meta.db_table,
}

# Shared tail: join the in-window candidates to their group's stats, apply the rule, score, cap.
# Placeholders: base params first, then (from, to, k) are bound in the order the SQL uses them.
_LINE_SQL = """
WITH base AS (
    SELECT li.id AS line_id, li.invoice_id, li.product_id, i.invoice_date,
           (li.quantity * li.conversion_factor)::float8 AS bq,
           li.taxable_value_snapshot::float8 AS tv
    FROM {line} li
    JOIN {inv} i ON i.id = li.invoice_id
    WHERE i.state = 'POSTED' AND i.invoice_date BETWEEN %(base_from)s AND %(to)s
),
vals AS (
    SELECT *, {xexpr} AS x FROM base
),
stats AS (
    SELECT product_id,
           count(x) AS n,
           percentile_cont(0.25) WITHIN GROUP (ORDER BY x) AS q1,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY x) AS med,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY x) AS q3
    FROM vals WHERE x IS NOT NULL
    GROUP BY product_id
    HAVING count(x) >= %(min_n)s
),
cand AS (
    SELECT v.*, s.n, s.q1, s.med, s.q3, (s.q3 - s.q1) AS iqr,
           s.q1 - %(k)s * (s.q3 - s.q1) AS lo, s.q3 + %(k)s * (s.q3 - s.q1) AS hi
    FROM vals v JOIN stats s ON s.product_id = v.product_id
    WHERE v.invoice_date BETWEEN %(from)s AND %(to)s AND v.x IS NOT NULL
),
flagged AS (
    SELECT c.*, {direction} AS direction, {score} AS score
    FROM cand c
    WHERE {rule}
)
SELECT f.line_id, f.invoice_id, i.invoice_number, f.invoice_date,
       i.customer_id, cu.name, f.product_id, p.name, p.base_unit,
       f.x, f.med, f.q1, f.q3, f.n, f.score, f.direction,
       count(*) OVER () AS total
FROM flagged f
JOIN {inv} i ON i.id = f.invoice_id
LEFT JOIN {cust} cu ON cu.id = i.customer_id
JOIN {prod} p ON p.id = f.product_id
ORDER BY f.score DESC, f.invoice_date DESC, f.line_id
LIMIT %(cap)s
"""

_PRICE = dict(
    xexpr="tv / NULLIF(bq, 0)",
    rule="c.med > 0 AND (c.x < c.lo OR c.x > c.hi) AND abs(c.x - c.med) / c.med >= 0.10",
    direction="CASE WHEN c.x > c.med THEN 'high' ELSE 'low' END",
    score="""CASE WHEN c.iqr > 0
                THEN abs(c.x - CASE WHEN c.x > c.hi THEN c.hi ELSE c.lo END) / c.iqr
                ELSE abs(c.x - c.med) / c.med * 10 END""",
)
_QUANTITY = dict(
    xexpr="bq",
    rule="c.x > c.hi AND c.x >= 3 * c.med",
    direction="'high'",
    score="""CASE WHEN c.iqr > 0 THEN (c.x - c.hi) / c.iqr
                 ELSE coalesce(abs(c.x - c.med) / NULLIF(c.med, 0) * 10, 0) END""",
)

_ORDER_SQL = """
WITH totals AS (
    SELECT i.id AS invoice_id, i.customer_id, i.invoice_date,
           coalesce(sum(li.taxable_value_snapshot), 0)::float8 AS x
    FROM {inv} i
    LEFT JOIN {line} li ON li.invoice_id = i.id
    WHERE i.state = 'POSTED' AND i.customer_id IS NOT NULL
      AND i.invoice_date BETWEEN %(base_from)s AND %(to)s
    GROUP BY i.id, i.customer_id, i.invoice_date
),
stats AS (
    SELECT customer_id,
           count(*) AS n,
           percentile_cont(0.25) WITHIN GROUP (ORDER BY x) AS q1,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY x) AS med,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY x) AS q3
    FROM totals
    GROUP BY customer_id
    HAVING count(*) >= %(min_n)s
),
cand AS (
    SELECT t.*, s.n, s.q1, s.med, s.q3, (s.q3 - s.q1) AS iqr,
           s.q1 - %(k)s * (s.q3 - s.q1) AS lo, s.q3 + %(k)s * (s.q3 - s.q1) AS hi
    FROM totals t JOIN stats s ON s.customer_id = t.customer_id
    WHERE t.invoice_date BETWEEN %(from)s AND %(to)s
),
flagged AS (
    SELECT c.*,
           CASE WHEN c.x > c.med THEN 'high' ELSE 'low' END AS direction,
           CASE WHEN c.iqr > 0
                THEN abs(c.x - CASE WHEN c.x > c.hi THEN c.hi ELSE c.lo END) / c.iqr
                ELSE coalesce(abs(c.x - c.med) / NULLIF(c.med, 0) * 10, 0) END AS score
    FROM cand c
    WHERE (c.x < c.lo OR c.x > c.hi) AND (c.x >= 2 * c.med OR c.x <= 0.5 * c.med)
)
SELECT NULL::bigint, f.invoice_id, i.invoice_number, f.invoice_date,
       f.customer_id, cu.name, NULL::bigint, NULL::text, NULL::text,
       f.x, f.med, f.q1, f.q3, f.n, f.score, f.direction,
       count(*) OVER () AS total
FROM flagged f
JOIN {inv} i ON i.id = f.invoice_id
JOIN {cust} cu ON cu.id = f.customer_id
ORDER BY f.score DESC, f.invoice_date DESC, f.invoice_id
LIMIT %(cap)s
"""

_CHECKED_SQL = """
SELECT
  (SELECT count(*) FROM {line} li JOIN {inv} i ON i.id = li.invoice_id
    WHERE i.state = 'POSTED' AND i.invoice_date BETWEEN %(from)s AND %(to)s),
  (SELECT count(*) FROM {inv} i
    WHERE i.state = 'POSTED' AND i.invoice_date BETWEEN %(from)s AND %(to)s),
  EXISTS (SELECT 1 FROM {line} li JOIN {inv} i ON i.id = li.invoice_id
           WHERE i.state = 'POSTED' AND i.invoice_date BETWEEN %(base_from)s AND %(to)s
           GROUP BY li.product_id HAVING count(*) >= %(min_n)s)
  OR
  EXISTS (SELECT 1 FROM {inv} i
           WHERE i.state = 'POSTED' AND i.customer_id IS NOT NULL
             AND i.invoice_date BETWEEN %(base_from)s AND %(to)s
           GROUP BY i.customer_id HAVING count(*) >= %(min_n)s)
"""


def _money_dec(value):
    return Decimal(repr(float(value))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _qty_dec(value):
    return Decimal(repr(float(value))).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def _inr(value):
    """₹ with Indian digit grouping and 2 decimals."""
    dec = _money_dec(value)
    sign = "-" if dec < 0 else ""
    whole, frac = f"{abs(dec):.2f}".split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups + [tail])
    return f"{sign}₹{whole}.{frac}"


def _qty_text(value):
    text = f"{_qty_dec(value):f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def _score_text(value):
    return str(Decimal(repr(float(value))).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def _run(cursor, template, params, **fmt):
    cursor.execute(template.format(**_T, **fmt), params)
    return cursor.fetchall()


def _flag(kind, row):
    (line_id, invoice_id, number, inv_date, cust_id, cust_name, prod_id, prod_name, unit,
     x, med, q1, q3, n, score, direction, _total) = row
    if kind == "quantity":
        value, usual = _qty_dec(x), (_qty_dec(med), _qty_dec(q1), _qty_dec(q3))
        text = _qty_text
    else:
        value, usual = _money_dec(x), (_money_dec(med), _money_dec(q1), _money_dec(q3))
        text = _inr
    # When the middle half of past values is a single value, a "₹540.00–₹540.00" range says nothing.
    same = text(q1) == text(q3)
    typical = f" (always {text(q1)} before)" if same and text(med) == text(q1) else (
        "" if same else f" ({text(q1)}\u2013{text(q3)} typical)"
    )
    if kind == "quantity":
        reason = f"{_qty_text(x)} {unit} in one line; usually {_qty_text(med)}{typical}."
    elif kind == "price":
        reason = f"Sold at {_inr(x)} per {unit}; usually {_inr(med)}{typical}."
    else:
        reason = f"Bill of {_inr(x)}; this customer usually spends {_inr(med)}{typical}."
    fmt = (lambda d: f"{d:.3f}") if kind == "quantity" else (lambda d: f"{d:.2f}")
    return {
        "type": kind,
        "direction": direction,
        "invoice": {"id": invoice_id, "number": number, "date": inv_date.isoformat()},
        "customer": {"id": cust_id, "name": cust_name} if cust_id is not None else None,
        "product": {"id": prod_id, "name": prod_name, "unit": unit} if kind != "order_size" else None,
        "line_id": line_id if kind != "order_size" else None,
        "value": fmt(value),
        "usual": {"median": fmt(usual[0]), "q1": fmt(usual[1]), "q3": fmt(usual[2]), "baseline_count": n},
        "score": _score_text(score),
        "reason": reason,
        "_date": inv_date,
        "_score": Decimal(_score_text(score)),
        "_id": line_id if kind != "order_size" else invoice_id,
    }


def anomalies(from_date, to_date, sensitivity=3.0, flag_type=None):
    """Return the "Unusual entries" payload for [from_date, to_date]."""
    k = float(sensitivity)
    params = {
        "from": from_date,
        "to": to_date,
        "base_from": to_date - timedelta(days=BASELINE_DAYS),
        "k": k,
        "min_n": MIN_BASELINE,
        "cap": MAX_FLAGS,
    }
    counts = {kind: 0 for kind in FLAG_TYPES}
    flags = []
    with connection.cursor() as cursor:
        for kind in FLAG_TYPES:
            if kind == "order_size":
                rows = _run(cursor, _ORDER_SQL, params)
            else:
                rows = _run(cursor, _LINE_SQL, params, **(_PRICE if kind == "price" else _QUANTITY))
            if rows:
                counts[kind] = rows[0][-1]
            if flag_type in (None, kind):
                flags.extend(_flag(kind, row) for row in rows)
        lines, invoices, enough = _run(cursor, _CHECKED_SQL, params)[0]

    flags.sort(key=lambda f: (-f["_score"], f["type"], f["_id"]))
    flags = flags[:MAX_FLAGS]
    flags.sort(key=lambda f: (-f["_date"].toordinal(), -f["_score"], f["type"], f["_id"]))
    for flag in flags:
        for key in ("_date", "_score", "_id"):
            del flag[key]

    counts["total"] = sum(counts[kind] for kind in FLAG_TYPES)
    return {
        "from": from_date.isoformat(),
        "to": to_date.isoformat(),
        "sensitivity": repr(k),
        "type": flag_type or None,
        "flags": flags,
        "counts": counts,
        "checked": {"lines": lines, "invoices": invoices},
        "enough_data": bool(enough),
    }
