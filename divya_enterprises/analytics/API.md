# Analytics API contract

Read-only "Insights" endpoints. Everything here reads billing, customer and inventory
tables and writes nothing. Aggregation happens in the database (ORM `annotate`/`aggregate`).

## Shared conventions

- Base path: `/api/analytics/`. Trailing slash required, like every other route in this project.
- Auth: the DRF defaults (session or token). When not logged in the response is **403**, not 401,
  because SessionAuthentication is listed first and sends no WWW-Authenticate header. Every
  endpoint in this project behaves the same way.
- Spans are inclusive: span = `to − from + 1` days.
- Permissions:
  - **Financial** endpoints (revenue, margin, receivables) use `accounts.permissions.IsAdminUser`, so staff get 403.
  - **Operational** endpoints (reorder, low stock; Phase 3) use `IsStaffUser`. They must never include cost, margin or revenue fields.
- Errors: `400 {"detail": "<human message>"}` for any invalid query parameter.
- Money is returned as a **string with 2 decimals** (`"1234.50"`) and quantity as a **string with 3 decimals** (`"12.000"`). Counts are integers. Dates are ISO `YYYY-MM-DD`.
- Common filters:
  - `from` and `to`: `YYYY-MM-DD`, inclusive on both ends. `from > to` returns 400. Both must lie
    within **2000-01-01 .. today + 366 days**, or the request gets 400. This bounds the
    response size and avoids date overflow. An omitted `from` defaults to the endpoint's default span ending
    on `to` (so passing only an old `to` still works), and an omitted `to` defaults to today.
  - `warehouse`: optional integer `Warehouse.id`. Omit it for all warehouses. A non-integer or unknown id returns 400.
    Invoices with a null `source_warehouse` belong to the **default warehouse**
    (`inventory.services.get_default_warehouse()`), so filtering by the default warehouse's id
    also matches `source_warehouse IS NULL`.
- Sales basis, used by every sales and margin metric:
  - Only `Invoice.state == POSTED` counts. DRAFT and CANCELLED are excluded.
  - Sales are dated by `Invoice.invoice_date`.
  - **Credit notes are subtracted** in the period of the *original invoice*, via
    `CreditNoteLineItem.invoice_line_item`. This is the same rule `billing/reports.py`
    `ProfitReportView` uses, so figures reconcile with `/api/reports/profit/`.
  - Invoice round-off is excluded. It is a whole-bill adjustment, not a product sale.
- Thin data: any response with history-dependent figures includes `"enough_data": bool`. The UI
  shows a "not enough data yet" placeholder instead of a chart when it is false.

## GET /api/analytics/sales-trend/  (Phase 0, admin-only)

Query:

| param | type | default | rule |
|---|---|---|---|
| `from` | date | today − 89 days | |
| `to` | date | today | |
| `granularity` | `day` \| `week` \| `month` | `day` if the span is ≤ 31 days, `week` if ≤ 183, else `month` | any other value returns 400; `day` with a span over 366 days returns 400; `week` with a span over 3,660 days (about 10 years) returns 400. `month` is bounded by the date window. |
| `warehouse` | int | all | see the conventions above |

Per line `L` of a matching POSTED invoice, with `CN(L)` = credit-note lines that reference `L`:

- `revenue` = Σ `L.line_total` − Σ `CN.line_total`
- `taxable` = Σ `L.taxable_value_snapshot` − Σ (`CN.line_total` − `CN.tax_amount`)
- `tax` = Σ `L.tax_amount` − Σ `CN.tax_amount`
- `qty` = Σ `L.quantity × L.conversion_factor` − Σ `CN.quantity` (base units; credit-note quantities are stored in base units)
- `credit_notes` = Σ `CN.line_total` (the amount reversed, shown for transparency)
- `invoice_count` = number of distinct POSTED invoices in the bucket (not reduced by credit notes)

Buckets: `TruncDay`, `TruncWeek` (weeks start on Monday) or `TruncMonth` of `invoice_date`.
`points` covers **every** bucket from the one containing `from` to the one containing `to`,
in ascending order, with empty buckets zero-filled. `period` is the bucket's start date.

200:
```json
{
  "from": "2026-09-01",
  "to": "2026-11-30",
  "granularity": "week",
  "warehouse": null,
  "basis": "POSTED invoices by invoice date; credit notes subtracted in the original invoice's period; round-off excluded.",
  "points": [
    {"period": "2026-08-31", "revenue": "15230.00", "taxable": "12906.78", "tax": "2323.22",
     "qty": "41.000", "invoice_count": 6, "credit_notes": "0.00"}
  ],
  "totals": {"revenue": "...", "taxable": "...", "tax": "...", "qty": "...", "invoice_count": 0, "credit_notes": "..."},
  "enough_data": true
}
```
- `warehouse` is `null` when not filtered, otherwise `{"id": 3, "name": "Main"}`.
- `enough_data` is true if and only if at least 2 points have `invoice_count > 0`.

Reconciliation (must hold, and is tested): for the same `from`/`to` with no warehouse filter,
`totals.taxable` equals `/api/reports/profit/` `taxable_sales_revenue`.

---

# Phase 1 endpoints (all admin-only: `IsAdminUser`)

## Shared margin basis (margins, top-movers)
Same line set and credit-note rule as sales-trend: POSTED invoices with `invoice_date` in
`[from, to]`, an optional `warehouse` filter with the same null = default rule, and credit notes
reversed against the original line. Per line `L`:
- `revenue` = `L.taxable_value_snapshot` − Σ (`CN.line_total` − `CN.tax_amount`). This is **tax-exclusive**.
- `cogs` = `L.cogs_amount` − Σ `CN.quantity` × `L.cost_price_snapshot`
- `qty` = `L.quantity × L.conversion_factor` − Σ `CN.quantity` (base units; credit-note quantities are stored in base units)
- `margin` = `revenue` − `cogs`
- `margin_pct` = `margin / revenue × 100`, or `null` when revenue is 0. This is **gross margin on sales**.
- `markup_pct` = `margin / cogs × 100`, or `null` when cogs is 0. This is margin on cost, the basis
  `/api/reports/profit/` calls `gross_margin_percent`.
Percentages are strings with 1 decimal (`"23.4"`).
Reconciliation (tested): with no warehouse filter, Σ `revenue` equals `/api/reports/profit/`
`taxable_sales_revenue` and Σ `cogs` equals its `taxable_cogs`.
Common params: `from`/`to` (default today − 29 .. today, with the same window and bounds rules as
sales-trend) and `warehouse`.

## GET /api/analytics/margins/
Extra params: `by` = `product` (default) | `customer` | `category`; `sort` = `margin` (default) |
`margin_pct` | `revenue`. Sorting is always descending, with ties broken by `key.name` ascending.
`category` means `Product.catalogue_category`. When it is null, `key` is `{"id": null, "name": "Uncategorised"}`.
Rows with revenue = 0 and cogs = 0 are omitted. With `by=customer`, invoices that have no customer
are grouped as `{"id": null, "name": "Walk-in customer"}`. A `by`, `sort`, `metric` or `limit`
that is present but empty returns 400. For `metric=qty`, `value` and `total` are 3-decimal
quantity strings.
200:
```json
{"from":"…","to":"…","by":"product","sort":"margin","warehouse":null,
 "rows":[{"key":{"id":12,"name":"Widget"},"revenue":"…","cogs":"…","margin":"…",
          "margin_pct":"23.4","markup_pct":"30.6","qty":"…"}],
 "totals":{"revenue":"…","cogs":"…","margin":"…","margin_pct":"…","markup_pct":"…"}}
```
`totals` covers all rows, not just the visible ones. There is no pagination: one row per
product, customer or category, which is bounded by the catalogue size.

## GET /api/analytics/top-movers/
Extra params: `metric` = `revenue` (default) | `qty` | `margin`; `limit` int 1..100 (default 20).
Products are ranked by `metric` descending, with ties broken by product name.
- `share_pct` = this product's value ÷ the sum of the metric over **all products with value > 0**, × 100.
- `cumulative_pct` = running Σ `share_pct` in rank order (the Pareto line).
- Products with value ≤ 0 are listed after the positive ones only if `limit` allows. Their
  `share_pct` and `cumulative_pct` are `null`.
- `pareto.items_for_80pct` = the smallest number of top products whose cumulative share reaches
  80%, computed over all positive products, not just `limit`. `pareto.total_items` = the count of
  products with value > 0.
- `qty` is in each product's base unit, so totals still mix units across products. The UI must say so
  for the qty metric.
200:
```json
{"from":"…","to":"…","metric":"revenue","limit":20,"warehouse":null,
 "rows":[{"rank":1,"product":{"id":12,"name":"Widget"},"value":"…","revenue":"…","qty":"…",
          "margin":"…","share_pct":"18.2","cumulative_pct":"18.2"}],
 "total":"…","pareto":{"items_for_80pct":7,"total_items":41},
 "enough_data": true}
```
`enough_data` = at least 3 products have value > 0.

## GET /api/analytics/receivables-aging/
Point-in-time as of today (`timezone.localdate()`). No date or warehouse filter. Extra param:
`dso_days` int 30..365 (default 90).

Open items per customer, built so their sum equals `Customer.outstanding_balance` exactly:
- Debit items, each with a date:
  - **opening**: `Customer.opening_balance`, undated, always the oldest
  - **invoice**: each POSTED invoice, valued at `total_amount` − Σ its payments + Σ reversals of
    those payments − Σ credit notes whose `original_invoice` is it. A negative value becomes a
    credit item instead.
  - **debit note**: `amount`, dated `created_at` local date
  - **reversal**: a reversal of a payment that is not linked to a POSTED invoice, dated `created_at` local date
- Credit items: payments not linked to a POSTED invoice (`invoice` null or not POSTED), credit
  notes on non-POSTED invoices, and negative invoice values.
- Clarifications from implementation:
  - A payment reduces an invoice only when the invoice is POSTED **and** belongs to the
    payment's customer. Otherwise the payment is an on-account credit for its own customer,
    which mirrors how `outstanding_balance` attributes payments.
  - A **negative opening balance** is a credit item.
  - Rows with a null customer are ignored, as they are in `outstanding_balance`.
- Credits are applied **oldest debit first (FIFO)**. What remains is aged by its date:
  - `age_days` = today − date
  - buckets `0-30`, `31-60`, `61-90` and `90+` (91 days and over); opening stays in its own
    `opening` column
- If credits exceed debits, the customer has an **advance**. It is reported as `advance` (a
  positive number) and the customer is left out of the buckets.
- `overdue` = the remaining amount of dated items older than `Customer.credit_days`, but only
  when `credit_days > 0`; otherwise `null`. The UI labels this as using the customer's *current*
  credit terms.
- Implementation note: open-item amounts per invoice, customer and note are aggregated in the
  DB; only the FIFO walk runs in Python, over open items. That is an allowed exception to "no
  Python loops".

DSO = Σ customer `total` (positive balances) ÷ credit sales in the last `dso_days` days ×
`dso_days`, to 1 decimal. Credit sales = POSTED `payment_type="credit"` invoices dated in
`(today − dso_days, today]`, at `total_amount` − Σ credit notes on them. When credit sales are 0,
`dso.value` is null.

200:
```json
{"as_of":"2026-12-17",
 "buckets":[{"key":"opening","amount":"…"},{"key":"0-30","amount":"…"},{"key":"31-60","amount":"…"},
            {"key":"61-90","amount":"…"},{"key":"90+","amount":"…"}],
 "total_outstanding":"…","total_overdue":"…","advances":"…",
 "customers":[{"id":5,"name":"Sharma Traders","credit_limit":"…","credit_days":30,
   "opening":"…","b0_30":"…","b31_60":"…","b61_90":"…","b90_plus":"…","total":"…",
   "overdue":"…"|null,"oldest_open_date":"2026-08-02"|null,"over_limit":true}],
 "dso":{"days":90,"value":"41.3"|null,"credit_sales":"…"},
 "check":{"customer_balance_total":"…","aging_net_total":"…","difference":"0.00"}}
```
- `customers` lists only customers with `total > 0`, sorted by `total` descending.
- `over_limit` = `credit_limit > 0` and `total > credit_limit`.
- `check.aging_net_total` = `total_outstanding` − `advances`, and must equal
  `customer_balance_total` = Σ `Customer.outstanding_balance` over all customers (tested).

## GET /api/analytics/dead-stock/
Extra params: `days` int 7..730 (default 90) and `warehouse`. Without `warehouse`, only
**sellable** warehouses (`Warehouse.is_sellable=True`) count; with it, only that warehouse.
- Stock per product = Σ `InventoryBalance.quantity_on_hand` over those warehouses, and value =
  Σ `quantity_on_hand × average_cost`. Products with no InventoryBalance rows (legacy) are
  ignored, and the response says so in `notes`.
- `last_sold` = max `invoice_date` over the product's POSTED invoice lines, all time, warehouse
  filter applied, or null if never sold.
- `stocked_since` = the local date of the earliest `StockLedger.created_at` for the product,
  with the same warehouse scope as stock (sellable warehouses only when `warehouse` is omitted).
- A product is **dead** when quantity > 0, `last_sold` is null or on or before today − `days`
  (no sale in the last `days` days),
  and `stocked_since` is on or before today − `days`. Products stocked more recently are too new
  to judge. A product with no StockLedger rows at all can't be dated and is excluded; `notes`
  says so.
- Percentages everywhere in analytics round **half-up** to 1 decimal. `items_for_80pct` compares
  raw values (cumulative value × 100 ≥ total × 80), not summed rounded shares.
- Sorted by `stock_value` descending.
200:
```json
{"as_of":"…","days":90,"warehouse":null,
 "rows":[{"product":{"id":3,"name":"…","category":"…"|null},"qty_on_hand":"…","stock_value":"…",
          "last_sold":"2026-07-01"|null,"days_since_sale":169|null,"stocked_since":"2026-03-01"}],
 "totals":{"count":4,"stock_value":"…","inventory_value":"…","share_pct":"12.5"|null},
 "notes":["Products without warehouse balances are not included."]}
```
- `inventory_value` = the value of all stock in the same warehouse scope.
- `share_pct` = dead `stock_value` ÷ `inventory_value` × 100, or null when there is no inventory.
- Stockout frequency is **moved to Phase 3 (reorder)**: it needs a running ledger sum and is
  about fast movers, not dead stock.

---

# Phase 2 endpoints (customer intelligence)

All three are **admin-only** (`IsAdminUser`): they expose customer spend. Code lives in
`analytics/rfm.py` (RFM + at-risk), `analytics/customer_insights.py`, `analytics/views_customers.py`
and `analytics/params_customers.py`.

## Shared customer basis
- `today` = `timezone.localdate()`.
- **Value** of a customer's purchases = net **taxable** (tax-exclusive) sales, the same per-line rule as
  the margin basis: Σ `taxable_value_snapshot` − Σ (`CN.line_total` − `CN.tax_amount`), POSTED invoices
  only, credit notes in the original invoice's period. Grouped by `invoice__customer_id` in the DB.
- **Orders** = count of distinct POSTED invoices (`invoice_date` in the window). A fully credited
  invoice still counts as an order.
- **Scored customers** = `Customer.is_active = True` with at least one POSTED invoice ever.
  Walk-in sales (null customer) and archived customers are never scored.
- Money: 2-decimal strings. Rates and percentages: strings (`orders_per_week` 2 decimals, `*_pct`
  1 decimal, rounded half-up), or `null` when the denominator is 0.

## GET /api/analytics/customers/rfm/
Params: `days` int 90..730, default 365 (the frequency/monetary window `[today − days + 1, today]`).
Non-integer, out-of-range or empty → 400.

Per scored customer:
- `recency_days` = today − last POSTED `invoice_date` (all time, not limited to the window), never below 0.
- `frequency` = orders in the window. `monetary` = value in the window (0 when fully credited; credit notes cannot exceed the invoice, so it is never negative in practice).

**Scores 1–5 (mid-rank percentile, documented and tested):** for each metric over the n scored
customers, `p = (worse + 0.5 × equal) / n`, where `worse` = customers with a strictly worse value and
`equal` = customers with the same value (including itself). `score = min(5, floor(p × 5) + 1)`.
"Worse" means a **larger** `recency_days`, or a **smaller** `frequency` / `monetary`.
Ties share a score; if everyone ties (or n = 1) everyone gets 3. Example, five distinct values:
p = 0.1, 0.3, 0.5, 0.7, 0.9 → scores 1, 2, 3, 4, 5.

**Segments, first matching rule wins:**
1. `dormant`: `recency_days > 180`.
2. `at_risk`: `r ≤ 2` and (`f ≥ 4` or `m ≥ 4`) — used to buy a lot, has gone quiet.
3. `champion`: `r ≥ 4` and `f ≥ 4` and `m ≥ 4`.
4. `regular`: `r ≥ 3` and `f ≥ 3`.
5. `occasional`: everything else.

The RFM `at_risk` segment compares a customer with *other customers*. The at-risk list below compares a
customer with *their own history*. They can disagree; the UI labels them differently.

`enough_data` = n ≥ 5. Rows are still returned when false.
Sort: segment order (champion, regular, at_risk, occasional, dormant), then `monetary` desc, then name.

```json
{
  "as_of": "2026-12-17", "days": 365,
  "rows": [{
    "customer": {"id": 7, "name": "Sharma Traders"},
    "last_purchase": "2026-12-10", "recency_days": 7,
    "frequency": 24, "monetary": "182000.00",
    "r": 5, "f": 5, "m": 5, "segment": "champion"
  }],
  "segments": {"champion": 1, "regular": 0, "at_risk": 0, "occasional": 0, "dormant": 0},
  "totals": {"customers": 1},
  "enough_data": false
}
```
`segments` always has all five keys.

## GET /api/analytics/customers/at-risk/
Params: `recent_weeks` int 4..26 (default 8); `drop_pct` int 10..90 (default 50). Bad/empty → 400.

Windows (inclusive dates):
- recent = `[today − 7×recent_weeks + 1, today]`; call its first day `recent_from`.
- baseline = `[recent_from − 182, recent_from − 1]` (26 weeks).

Per scored customer, with `first` = first POSTED invoice date ever:
- `baseline_weeks` = (`recent_from` − max(`recent_from − 182`, `first`)).days / 7 — a customer who
  started mid-baseline is measured only over the weeks they existed.
- baseline/recent `orders_per_week` = orders in the window / its weeks; `value_per_week` likewise.
- **status**:
  - `building_baseline` if `first > recent_from − 84` (less than 12 weeks of history before the
    recent window) **or** fewer than 3 baseline orders.
  - else `at_risk` if `order_drop_pct ≥ drop_pct` **or** `value_drop_pct ≥ drop_pct`, where
    `X_drop_pct = (1 − recent_rate / baseline_rate) × 100` (null when the baseline rate is ≤ 0;
    negative means growth).
  - else `ok`.
- `reasons`: the subset of `["orders", "value"]` that crossed the threshold, in that order.
  The UI turns them into sentences; the backend returns no prose.

`enough_data` = the shop's earliest POSTED invoice (any customer) is on or before `recent_from − 84`.
`rows` contains **only** `at_risk` customers, sorted by baseline `value_per_week` desc, then name.

```json
{
  "as_of": "2026-12-17", "recent_weeks": 8, "drop_pct": 50,
  "recent": {"from": "2026-10-23", "to": "2026-12-17"},
  "baseline": {"from": "2026-04-24", "to": "2026-10-22"},
  "rows": [{
    "customer": {"id": 7, "name": "Sharma Traders"},
    "last_purchase": "2026-09-30", "days_since_last": 78,
    "baseline": {"weeks": "26.0", "orders": 18, "orders_per_week": "0.69", "value_per_week": "4200.00"},
    "recent": {"orders": 1, "orders_per_week": "0.13", "value_per_week": "500.00"},
    "order_drop_pct": "81.9", "value_drop_pct": "88.1",
    "reasons": ["orders", "value"]
  }],
  "counts": {"at_risk": 1, "ok": 12, "building_baseline": 3},
  "enough_data": true
}
```
`baseline.weeks` is a 1-decimal string.

## GET /api/analytics/customers/<id>/insights/
No params. Unknown id → 404 `{"detail": ...}`. Archived customers are served (with `rfm`/`at_risk`
reflecting that they are not scored).

- `orders`: `total` (all-time POSTED invoices), `last_365` (in `[today − 364, today]`),
  `first_purchase`, `last_purchase` (null if none), `avg_days_between` =
  (last − first).days / (total − 1), 1-decimal string, null when total < 2.
- `payments`: `avg_days_to_pay` = amount-weighted mean of max(0, `payment_date` − `invoice.invoice_date`)
  over this customer's payments with `payment_date` in `[today − 364, today]` that are linked to a POSTED
  **credit** (`payment_type="credit"`) invoice **of the same customer**, each weighted by its amount minus
  any `PaymentReversal` (fully reversed payments drop out). 1-decimal string, null when
  there are none. `payments_counted` = how many payments were used. Unlinked (on-account) payments
  are not counted, because they can't be dated against a bill. Computed in the DB.
- `mix` (last 365 days, by invoice `payment_type`): `cash` and `credit` each `{"invoices": int,
  "value": money}`; `credit_share_pct` = credit value / (cash + credit value) × 100, null when 0.
- `trend`: 12 calendar months ending with the current month, oldest first, zero-filled:
  `[{"period": "2026-01-01", "value": "0.00"}, ...]` (value basis above).
- `rfm`: the customer's RFM row with the default `days=365`, without the `customer` key, or `null`
  when not scored.
- `at_risk`: `{"status": "at_risk"|"ok"|"building_baseline"|"not_scored", "order_drop_pct",
  "value_drop_pct", "reasons"}` using the default `recent_weeks=8`, `drop_pct=50`; pcts null and
  reasons `[]` unless status is `at_risk` or `ok`.
- `enough_data` = `orders.total ≥ 3`.

```json
{
  "as_of": "2026-12-17",
  "customer": {"id": 7, "name": "Sharma Traders", "credit_days": 30, "is_active": true},
  "orders": {"total": 40, "last_365": 24, "first_purchase": "2025-03-02", "last_purchase": "2026-12-10", "avg_days_between": "16.4"},
  "payments": {"avg_days_to_pay": "21.5", "payments_counted": 18},
  "mix": {"cash": {"invoices": 4, "value": "12000.00"}, "credit": {"invoices": 20, "value": "170000.00"}, "credit_share_pct": "93.4"},
  "trend": [{"period": "2026-01-01", "value": "15000.00"}],
  "rfm": {"last_purchase": "2026-12-10", "recency_days": 7, "frequency": 24, "monetary": "182000.00", "r": 5, "f": 5, "m": 5, "segment": "champion"},
  "at_risk": {"status": "ok", "order_drop_pct": "-10.0", "value_drop_pct": "5.2", "reasons": []},
  "enough_data": true
}
```

## Python contract (analytics/rfm.py), used by customer_insights.py
```python
def rfm(as_of: date, days: int) -> dict            # the /customers/rfm/ payload
def customer_rfm(customer_id: int, as_of: date, days: int = 365) -> dict | None   # row without "customer"
def at_risk(as_of: date, recent_weeks: int, drop_pct: int) -> dict                # the /customers/at-risk/ payload
def customer_risk(customer_id: int, as_of: date, recent_weeks: int = 8, drop_pct: int = 50) -> dict
    # {"status", "order_drop_pct", "value_drop_pct", "reasons"}; status "not_scored" for unscored customers
```

---

# Phase 3 endpoints (inventory intelligence)

Code lives in `analytics/stats.py` (shared percentile aggregate), `analytics/reorder.py`,
`analytics/views_reorder.py`, `analytics/anomalies.py` and `analytics/views_anomalies.py`.
Routes are already in `analytics/urls.py`.

## Shared inventory basis
- `today` = `timezone.localdate()`.
- **Base units.** Stock is kept in the product's base unit (`Product.base_unit`). Sales are converted
  to base units as `quantity × conversion_factor`. A credit note reverses `CN.quantity` base units
  (`create_credit_note` stores reversal quantities in base units already). (`base_quantity` is not used because legacy rows may hold 0.)
- **Stock on hand** = Σ `InventoryBalance.quantity_on_hand`, with the same warehouse scope as dead stock:
  sellable warehouses when `warehouse` is omitted, otherwise that warehouse only.
- **Robust statistics.** "Usual" values use the median and the interquartile range (IQR = Q3 − Q1),
  computed in PostgreSQL with `percentile_cont(p) WITHIN GROUP (ORDER BY x)`. A shared Django aggregate
  `analytics.stats.PercentileCont(expression, p, output_field=...)` implements this.
- Quantities are 3-decimal strings and money is a 2-decimal string. Rates (`avg_daily_sales`) use 3 decimals.
  Day counts are integers. `*_pct` values have 1 decimal (half-up).

## GET /api/analytics/reorder/  (staff-visible: `IsStaffUser`)
**No money fields of any kind**: no cost, price, value or margin. Supplier name is allowed.
`supplier` = `Product.supplier`, or else the supplier on the product's most recent POSTED purchase
bill (any date), or else null.

Params (400 on any invalid value):
- `days` int 14..365, default 90: the sales window used for the average.
- `safety_days` int 0..60, default 7: safety stock expressed as days of sales.
- `cover_days` int 7..120, default 30: how many days of sales an order should cover once it arrives.
- `default_lead_days` int 1..60, default 7: used when the lead time can't be estimated.
- `warehouse`: as in the shared conventions (affects stock scope **and** sales via the `source_warehouse` rule).

### Formula (documented in the response `formula` field too)
Per **active** product (`Product.is_active = True`):
1. `net_sold` = Σ over POSTED lines with `invoice_date` in [today − days + 1, today] of
   `quantity × conversion_factor − cn_qty` (cn_qty is already in base units).
2. `effective_days` = min(`days`, today − `first_stocked` + 1), floored at 7. Here `first_stocked` is the local date of
   the product's earliest `StockLedger.created_at` in scope. If there is no ledger row, use `days`.
   This stops new products looking slow because of days before they existed.
3. `avg_daily_sales` = `net_sold` ÷ `effective_days`, not negative.
4. **Lead time (estimated).** Take the product's POSTED `PurchaseInvoice`s (`state = POSTED`) with
   `invoice_date` in [today − 364, today] that have a line for the product, and let n = their distinct
   count. If n ≥ 3, `lead_time_days` = round-half-up((max date − min date) ÷ (n − 1)), clamped to 1..60,
   and `lead_time_source` = `"purchase_history"`. Otherwise `lead_time_days` = `default_lead_days` and
   `lead_time_source` = `"default"`. With no purchase-order data, this is really the usual gap
   between restocks. The UI labels it "Days between restocks (est.)".
5. `safety_stock` = `avg_daily_sales × safety_days`.
6. `reorder_point` = max(`avg_daily_sales × lead_time_days + safety_stock`, `Product.low_stock_threshold`).
   The owner's own low-stock level acts as a floor.
7. `order_up_to` = `reorder_point + avg_daily_sales × cover_days`.
8. `suggested_qty` = max(0, ceil(`order_up_to − on_hand`)) in whole base units.
9. `days_of_cover` = 0 when `on_hand` ≤ 0 (this wins). Otherwise floor(`on_hand ÷ avg_daily_sales`), or null when `avg_daily_sales` = 0.

A product is **listed** when `reorder_point > 0` and `on_hand ≤ reorder_point`.
Sort order: `days_of_cover` ascending with nulls last, then `suggested_qty` descending, then name (case-insensitive), then id.

**Stockouts** (moved here from dead stock): `stockouts` = the number of SALE `StockLedger`
movements (scope warehouses) dated in the sales window that take the product's **running** stock
across the scope warehouses (all-time Σ `quantity_change` ordered by `created_at, id`) from above 0 to ≤ 0.
Each run-out counts once: further sales while the running total is already ≤ 0 do not add to it.
This also stops late-entered opening stock, which leaves an early negative running total, from inflating the count. Computed with a
window function in the DB. A single raw parameterised SQL query is acceptable if the ORM cannot
express it. It returns 0 when nothing hit zero.

```json
{"as_of":"2026-12-17","warehouse":null,
 "params":{"days":90,"safety_days":7,"cover_days":30,"default_lead_days":7},
 "formula":"reorder point = max(avg daily sales × lead time + avg daily sales × safety days, low-stock level); suggested = avg daily sales × cover days + reorder point − on hand, rounded up",
 "rows":[{"product":{"id":3,"name":"…","category":"…"|null,"unit":"piece"},
          "supplier":{"id":2,"name":"…"}|null,
          "on_hand":"4.000","avg_daily_sales":"1.250","effective_days":90,"sales_days":31,
          "lead_time_days":12,"lead_time_source":"purchase_history"|"default",
          "safety_stock":"8.750","reorder_point":"23.750","low_stock_threshold":"10.000",
          "suggested_qty":"57.000","days_of_cover":3|null,"stockouts":2}],
 "counts":{"listed":5,"out_of_stock":1,"estimated_lead_time":3},
 "enough_data":true}
```
- `sales_days` = the number of distinct `invoice_date`s with a POSTED sale of the product in the window.
- `counts.out_of_stock` counts listed rows with `on_hand ≤ 0`. `counts.estimated_lead_time` counts listed rows whose source is `purchase_history`.
- `enough_data` is true when at least one active product has `sales_days ≥ 3`.
- Query budget: a constant number of queries regardless of product count (tests assert this).

## GET /api/analytics/anomalies/  (admin-only: `IsAdminUser`; shows prices)
"Unusual entries". The flags are rule-based and labelled "smart rules"; they are never called AI.

Params:
- `from` and `to`: shared rules, default last 30 days (today − 29 .. today). The span may be at most 366 days.
- `sensitivity` float 1.0..5.0, default 3.0: the IQR multiplier k. A higher value means fewer flags.
- `type` optional: `price`, `quantity` or `order_size`. Omit it for all types. Any other value gets 400.

Baseline: POSTED invoices (or their lines) with `invoice_date` in [`to` − 364, `to`]. The baseline
includes the flagged entry itself, because median and IQR tolerate that. Credit notes are ignored:
the flags describe what was billed. Only POSTED invoices whose `invoice_date` is in [from, to] can be flagged.
Fences: low = Q1 − k·IQR and high = Q3 + k·IQR.

Rules:
1. **price** (per line). `unit_rate` = `taxable_value_snapshot ÷ (quantity × conversion_factor)`, which is the net rate per
   base unit after discount and before tax. Lines with base quantity 0 are skipped. Needs ≥ 5 baseline lines for the product.
   Flag when `unit_rate` is outside [low, high] **and** |unit_rate − median| ÷ median ≥ 10%. The second test
   lets a fixed-price product (IQR 0) flag any real deviation without flagging paise noise.
   `direction` = `"high"` or `"low"`.
2. **quantity** (per line). `x` = base quantity. Needs ≥ 5 baseline lines for the product. Flag only on the high
   side: median > 0 **and** x > high **and** x ≥ 3 × median.
3. **order_size** (per invoice, customer invoices only; walk-ins are skipped). `x` = Σ `taxable_value_snapshot` of
   the invoice's lines. Needs ≥ 5 baseline invoices for the customer. Flag when median > 0 **and** x is
   outside [low, high] **and** (x ≥ 2 × median **or** x ≤ 0.5 × median). A zero median has no "usual" to compare
   against, so like price, quantity and order_size need a positive median.

`score` = the distance beyond the fence in IQRs, |x − fence| ÷ IQR, rounded to 1 decimal. When IQR = 0 it is
|x − median| ÷ median × 10 instead, so fixed-price outliers still rank. Each flag carries a
human-readable `reason` built server-side (₹ in en-IN with 2 decimals; quantities without trailing zeros), for example:
- price: `"Sold at ₹40.00 per piece; usually ₹50.00 (₹48.00–₹52.00 typical)."`
- quantity: `"60 piece in one line; usually 5 (3–8 typical)."`
- order_size: `"Bill of ₹92,000.00; this customer usually spends ₹12,500.00 (₹9,000.00–₹15,000.00 typical)."`
  The "typical" range shown is Q1–Q3, not the fences.
  When Q1 and Q3 format the same, the range is dropped. If the median is also that value, the reason says "(always ₹50.00 before)" instead. For example: `"Sold at ₹60.00 per piece; usually ₹50.00 (always ₹50.00 before)."`

```json
{"from":"…","to":"…","sensitivity":"3.0","type":null,
 "flags":[{"type":"price"|"quantity"|"order_size","direction":"high"|"low",
           "invoice":{"id":10,"number":"INV-…","date":"2026-12-02"},
           "customer":{"id":4,"name":"…"}|null,
           "product":{"id":3,"name":"…","unit":"piece"}|null,
           "line_id":55|null,
           "value":"40.00","usual":{"median":"50.00","q1":"48.00","q3":"52.00","baseline_count":23},
           "score":"4.2","reason":"…"}],
 "counts":{"price":2,"quantity":1,"order_size":0,"total":3},
 "checked":{"lines":340,"invoices":120},
 "enough_data":true}
```
- `value` and `usual` are money strings for price and order_size, and 3-decimal quantities for quantity.
- `product` and `line_id` are null for order_size.
- Sorted by invoice date descending, then score descending, then type, then line_id or invoice id.
- `checked` = the POSTED lines and invoices in [from, to] (before the type filter).
- `enough_data` is false when no product reaches 5 baseline lines and no customer reaches 5 baseline invoices.
- `counts` always cover **all three types** (ignoring `type`) and all flags found, not just those returned, so the UI can show per-type chip counts. `total` = the sum of the three.
- At most **200** flags (after the `type` filter) are returned, highest score first, then put in the sort order above.
- All fences and comparisons run in the DB (Subquery or joined percentile annotations). Python only formats the rows it returns.

---

# Phase 4 endpoints (credit-risk score)

**Display only.** Nothing in billing reads these figures. They never block, warn inside, or change
invoice creation or posting. The backend's existing credit-limit check is untouched. The UI labels this "Credit risk (smart rules)".
Code: `analytics/credit_risk.py` (pure functions) and `analytics/views_credit_risk.py`. Routes are in `analytics/urls.py`.

## Python contract
- `credit_risk(customer, today=None) -> dict`: the full admin payload below, minus the envelope keys
  added by the view. `customer` is a `Customer` instance.
- `credit_risk_band(customer, today=None) -> str`: one of `"low"`, `"medium"`, `"high"` or `"unknown"`. It must equal
  `credit_risk(customer)["band"]`.

## Definitions (today = `timezone.localdate()`)
- **Terms** `terms_days` = `Customer.credit_days` if > 0, else **30** (`terms_source` = `"customer"` or `"default"`).
- **Scored invoices** = the customer's POSTED invoices with `payment_type = "credit"` and `invoice_date`
  in [today − 364, today]. **Net value** `V` = `total_amount` − Σ `CreditNote.total_amount` with that
  `original_invoice`. Invoices with V ≤ 0 are skipped. `due_date` = `invoice_date + terms_days`.
- **Settlement walk** (per customer, in Python over that customer's items only, which is the same allowed exception as
  receivables aging). Aggregate per item in the DB, then:
  1. Debits are every POSTED invoice of the customer (any payment type and any date, valued
     `total_amount − Σ credit notes`), `opening_balance` (when > 0, dated before everything), and debit
     notes (dated by local `created_at`). Each starts with remaining = its value.
  2. Each payment linked to one of the customer's own POSTED invoices applies to **that invoice** on its
     `payment_date` (or on the invoice's date if the payment is dated earlier, because it can't settle a bill that
     doesn't exist yet), for `amount − Σ its PaymentReversal.amount`. Any excess beyond the invoice's
     remaining value carries forward as an on-account credit on the same date.
  3. Other credits (payments not linked to the customer's POSTED invoice, net of their reversals, dated by `payment_date`;
     credit notes on non-POSTED invoices, dated by local `created_at`; a negative opening balance, dated before everything) apply
     **FIFO** to the oldest open debit (by date, then kind opening < invoice < debit note, then id) on their own date. An
     unused credit waits and applies to debits as they arise (on the debit's date).
  4. Process events in date order. On the same date, debits come before credits. Events dated after today are
     treated as dated today, as `outstanding_balance` counts them.
  4a. An invoice whose credit notes exceed its total is a zero debit. The excess is an on-account credit on the
     invoice's date.
  5. An invoice is **settled** on the date its remaining value reaches 0.
- **On-time share**: for scored invoices whose `due_date` ≤ today, the value-weighted share settled
  on or before `due_date`. `overdue_rate` = 1 − that share, computed in [0, 1]. A scored invoice not yet due is excluded.
  `overdue_rate` is null when no scored invoice is due yet.
- **Days to settle** `avg_days_to_settle` = the value-weighted average over scored invoices of
  (settled date − invoice_date). An unsettled invoice uses (today − invoice_date), so unpaid bills count
  against the customer. It is never negative.
- **Outstanding** = `Customer.outstanding_balance` (the existing property; an advance means ≤ 0).

## Score
Three factors, each in [0, 1]:
- `exposure` = min(max(outstanding, 0) ÷ `credit_limit`, 1) when `credit_limit` > 0. When `credit_limit` = 0 (no limit set),
  `exposure` = 0.5 if outstanding > 0, else 0, and `exposure_source` = `"no_limit"` (otherwise `"limit"`).
- `overdue` = `overdue_rate`.
- `delay` = min(`avg_days_to_settle` ÷ (2 × `terms_days`), 1). Settling at twice the terms or slower gives 1.

`score` = round-half-up(100 × ∛(exposure × overdue × delay)), an integer 0..100. This is the geometric mean, so
any zero factor gives 0: nothing owed, always on time, or paid instantly all mean low risk.

**Bands**: `high` when score ≥ 60, `medium` when 35..59, `low` when < 35.
**Not enough data** → `score` null, `band` = `"unknown"`, `enough_data` false. This applies when fewer than 3 scored invoices exist, or
`overdue_rate` is null. Factors that can be computed are still returned. The rest are null.

## GET /api/analytics/customers/<id>/credit-risk/  (admin-only: `IsAdminUser`)
404 for an unknown id. Archived customers are served.
```json
{"customer":{"id":4,"name":"…","credit_limit":"50000.00","credit_days":30},
 "as_of":"2026-12-17","score":72|null,"band":"high"|"medium"|"low"|"unknown","enough_data":true,
 "factors":{
   "exposure":{"value":"0.840"|null,"outstanding":"42000.00","credit_limit":"50000.00","source":"limit"|"no_limit"},
   "overdue":{"value":"0.400"|null,"invoices_due":10,"late_or_open":4,"due_value":"…","late_value":"…"},
   "delay":{"value":"0.750"|null,"avg_days_to_settle":"45.0"|null,"terms_days":30,"terms_source":"customer"|"default"}},
 "scored_invoices":12,
 "reasons":["Owes 84% of the credit limit.","4 of the last 10 credit bills were paid late or are still open.",
            "Takes 45 days on average to settle; terms are 30 days."],
 "formula":"score = 100 × cube root(exposure × overdue × delay); high ≥ 60, medium 35–59, low < 35"}
```
- Factor `value`s are 3-decimal strings. `avg_days_to_settle` has 1 decimal. Money values are 2-decimal strings.
- `late_or_open` counts due scored invoices not settled by their due date. `late_value` is their value.
- `reasons` are plain sentences built server-side, one per factor that can be computed and is > 0, in the order
  exposure, overdue, delay. With no limit set, the exposure reason is "No credit limit set; owes ₹X." (₹ with en-IN grouping).
  When `band` is "unknown", the first reason is "Fewer than 3 credit bills in the last year." If there are 3 or more but
  none is due yet, it is "No credit bill has reached its due date yet." instead.
- Query count: constant, not growing with the number of invoices or payments.

## GET /api/analytics/customers/<id>/credit-risk-band/  (staff-visible: `IsStaffUser`)
Band only, for the New invoice hint. **No amounts, score, factors or reasons.**
```json
{"customer_id":4,"band":"high"|"medium"|"low"|"unknown"}
```
404 for an unknown id. The UI shows a hint only for `medium` and `high`, and only while a **credit** bill is being made.
