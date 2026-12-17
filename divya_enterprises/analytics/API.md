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
    response size and avoids date overflow.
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
- `qty` = Σ `L.quantity` − Σ `CN.quantity`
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
- `qty` = `L.quantity` − Σ `CN.quantity`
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
- `qty` sums `InvoiceLineItem.quantity`, which mixes units across products. The UI must say so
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
- `stocked_since` = the local date of the earliest `StockLedger.created_at` for the product
  (warehouse filter applied).
- A product is **dead** when quantity > 0, `last_sold` is null or earlier than today − `days`,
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
