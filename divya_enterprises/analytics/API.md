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
