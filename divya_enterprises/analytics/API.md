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
