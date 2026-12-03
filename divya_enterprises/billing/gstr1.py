"""GSTR-1 HSN-wise Sales GST report, in the layout of Marg's GST_DETAIL.

The CA files GSTR-1 from this report, so every figure is a stored snapshot.
Nothing here recomputes GST.

SOURCE
  POSTED invoices whose invoice_date falls in [from, to] (both inclusive).
  DRAFT and CANCELLED invoices are excluded. An amended replacement is its
  own POSTED invoice and is reported as one.
  Per line: hsn_sac_snapshot, taxable_value_snapshot, tax_rate,
  cgst/sgst/igst rate and amount, line_total, base_quantity and
  base_unit_snapshot, exactly as stored at posting.

LOCAL / CENTRAL
  A line with IGST is Central; a line with CGST/SGST is Local. A 0% line
  has neither, so it takes the invoice's place of supply compared with the
  seller's state code.

SECTIONS (the rows of the "GSTR1 Detail" sheet)
  B2B (Table 4A): invoices whose customer GSTIN snapshot is filled in.
    One block per invoice, one row per (HSN, rate). The first row carries the
    invoice fields (customer, GSTIN, date, number, invoice value, Local/
    Central, type); later rows carry only HSN, quantity, amount, taxable
    value and tax.
  B2C Large (Table 5): unregistered, inter-state, invoice value above
    B2CL_INVOICE_VALUE_THRESHOLD. Listed invoice-wise like B2B.
  B2C Small (Table 7): every other unregistered invoice, consolidated by
    Local/Central, place of supply and rate. Customers are not listed.
  Nil Rated/Exempted (Table 8): lines billed at 0% with no tax. They are
    kept out of the B2B/B2C rows and reported in this footer row instead.
  Export invoices, tax liability on advance, set-off of tax on advance:
    StockBill records none of these, so each is shown as 0.00.
  Gross Total = B2B + B2C Large + B2C Small + Nil Rated + Export
    + Advance liability - Advance set-off.

AMOUNTS
  Quantity is base_quantity, in the product's base unit (the UQC).
  Amount is taxable value + GST for the row (the sum of line_total).
  Invoice Value is the invoice's stored total_amount, which includes the
    invoice's round-off. Round-off is never part of taxable value, so
    Gross Invoice Value = Gross Amount + total round-off.
  Cess is not charged in StockBill, so it is 0.00 everywhere.

CREDIT NOTES (Table 9B CDNR / CDNUR): INCLUDED, as a separate section
  Credit notes dated in the period (note_date) are listed below the Gross
  Total as NEGATIVE adjustments, one row per (HSN, rate), using the stored
  credit-note line amounts. The taxable value is line_total - tax_amount,
  the same definition the profit and tax reports use. The HSN and UQC come
  from the original invoice line's snapshot. The Gross Total stays
  sales-only, so it ties to the invoices; the Net Total deducts the notes.

HSN SUMMARY (Table 12)
  Grouped by B2B/B2C, HSN, UQC and rate (the current GSTR-1 format has
  separate B2B and B2C HSN tables, with a rate column). Sales are shown
  gross; credit notes are shown separately, then net. Its totals must equal
  the Gross Total.

TIE-OUT
  reconciliation.checks compares the report's own totals with independent
  database aggregates over the same POSTED lines and invoices, and checks
  that every invoice's (HSN, rate) rows add up to that invoice's lines. If
  any check fails, status is "attention" and the export says DO NOT FILE.

BLANK HSN
  Lines with a blank hsn_sac_snapshot are never dropped. They appear with
  an empty HSN, are counted in every total, and are listed by product in
  blank_hsn so the product master can be fixed.
"""

from collections import defaultdict
from datetime import date
from decimal import Decimal

from django.db.models import Count, DecimalField, F, Sum, Value
from django.db.models.functions import Coalesce
from django.http import HttpResponse
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsStaffUser
from inventory.models import Product

from .models import BusinessProfile, CreditNote, CreditNoteLineItem, Invoice, InvoiceLineItem

ZERO = Decimal("0.00")
ZERO_QTY = Decimal("0.000")
MONEY_FIELD = DecimalField(max_digits=18, decimal_places=2)
QUANTITY_FIELD = DecimalField(max_digits=18, decimal_places=3)

# GSTR-1 Table 5 (B2C Large): inter-state supply to an unregistered person
# with invoice value above this amount. Rs 1,00,000 since 1 Aug 2024
# (it was Rs 2,50,000 before). The CA should confirm the limit in force.
B2CL_INVOICE_VALUE_THRESHOLD = Decimal("100000.00")
# A credit-note line whose stored taxable value (line_total - tax_amount)
# differs from its share of the original line's taxable value by more than
# this is flagged for review. Rounding alone stays within a few paise.
CREDIT_NOTE_TAXABLE_TOLERANCE = Decimal("0.05")

SUPPLY_LOCAL = "Local"
SUPPLY_CENTRAL = "Central"
SUPPLY_MIXED = "Mixed"

BUCKET_B2B = "B2B"
BUCKET_B2C = "B2C"

INVOICE_TYPE_B2B = "Regular B2B"
INVOICE_TYPE_B2CL = "B2C Large"
INVOICE_TYPE_B2CS = "B2C Small"
NOTE_TYPE_CDNR = "Credit Note (CDNR)"
NOTE_TYPE_CDNUR = "Credit Note (Unregistered)"

UQC_BY_UNIT = {
    "piece": "PCS-PIECES",
    "box": "BOX-BOX",
    "carton": "CTN-CARTONS",
}
UQC_OTHER = "OTH-OTHERS"

COLUMNS = [
    "S.No",
    "Desc",
    "GSTIN",
    "Invoice Date",
    "Invoice No.",
    "Invoice Value",
    "Local/Central",
    "Invoice Type",
    "HSN Code",
    "Quantity",
    "Amount",
    "Taxable Amount",
    "SGST %",
    "SGST Amt",
    "CGST %",
    "CGST Amt",
    "IGST %",
    "IGST Amt",
    "Cess",
    "Total GST",
]

HSN_COLUMNS = [
    "HSN",
    "Description",
    "UQC",
    "Total Qty",
    "Total Value",
    "Rate %",
    "Taxable Value",
    "IGST",
    "CGST",
    "SGST",
    "Cess",
]

AMOUNT_KEYS = ("quantity", "amount", "taxable", "sgst", "cgst", "igst", "cess", "total_gst")

LINE_FIELDS = (
    "id",
    "invoice_id",
    "product_id",
    "product_name_snapshot",
    "hsn_sac_snapshot",
    "base_unit_snapshot",
    "base_quantity",
    "tax_rate",
    "cgst_rate",
    "sgst_rate",
    "igst_rate",
    "cgst_amount",
    "sgst_amount",
    "igst_amount",
    "tax_amount",
    "taxable_value_snapshot",
    "line_total",
)


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------


def _totals(**extra):
    values = {key: ZERO for key in AMOUNT_KEYS}
    values["quantity"] = ZERO_QTY
    values.update(extra)
    return values


def _add(target, source, sign=1):
    for key in AMOUNT_KEYS:
        target[key] += source[key] * sign
    return target


def _line_amounts(line):
    """The stored amounts of one invoice line, under report column names."""
    sgst = line["sgst_amount"]
    cgst = line["cgst_amount"]
    igst = line["igst_amount"]
    return {
        "quantity": line["base_quantity"],
        "amount": line["line_total"],
        "taxable": line["taxable_value_snapshot"],
        "sgst": sgst,
        "cgst": cgst,
        "igst": igst,
        "cess": ZERO,
        "total_gst": sgst + cgst + igst,
    }


def _clean(value):
    return (value or "").strip()


def _rate_key(line):
    return (line["tax_rate"], line["sgst_rate"], line["cgst_rate"], line["igst_rate"])


def _is_nil(line):
    return (
        line["tax_rate"] == 0
        and line["sgst_amount"] == 0
        and line["cgst_amount"] == 0
        and line["igst_amount"] == 0
    )


def _invoice_place_supply_type(invoice):
    pos = _clean(invoice.place_of_supply)
    seller = _clean(invoice.seller_state_code_snapshot)
    if pos and seller and pos != seller:
        return SUPPLY_CENTRAL
    return SUPPLY_LOCAL


def _line_supply_type(line, invoice):
    if line["igst_amount"] or line["igst_rate"]:
        return SUPPLY_CENTRAL
    if line["cgst_amount"] or line["sgst_amount"] or line["cgst_rate"] or line["sgst_rate"]:
        return SUPPLY_LOCAL
    return _invoice_place_supply_type(invoice)


def _invoice_supply_type(invoice, lines):
    kinds = {_line_supply_type(line, invoice) for line in lines}
    if not kinds:
        return _invoice_place_supply_type(invoice)
    if len(kinds) == 1:
        return kinds.pop()
    return SUPPLY_MIXED


def _uqc(unit):
    return UQC_BY_UNIT.get(_clean(unit).lower(), UQC_OTHER)


def _hsn_sort_key(hsn):
    # Blank HSN sorts last so it stands out at the end of a block.
    return (hsn == "", hsn)


def _ddmmyyyy(value):
    return value.strftime("%d/%m/%Y") if value else ""


def _group_rows(lines, amounts_of=_line_amounts):
    """Sum lines per (HSN, rate). Returns [(hsn, rate_key, totals)], sorted."""
    groups = {}
    for line in lines:
        key = (_clean(line["hsn_sac_snapshot"]), _rate_key(line))
        groups.setdefault(key, _totals())
        _add(groups[key], amounts_of(line))
    return [
        (hsn, rate_key, groups[(hsn, rate_key)])
        for hsn, rate_key in sorted(groups, key=lambda k: (_hsn_sort_key(k[0]), k[1]))
    ]


def _detail_row(*, hsn, rate_key, totals, header=None):
    _tax_rate, sgst_rate, cgst_rate, igst_rate = rate_key
    row = {
        "first_row": header is not None,
        "s_no": None,
        "desc": "",
        "gstin": "",
        "invoice_date": None,
        "invoice_no": "",
        "invoice_value": None,
        "supply_type": "",
        "invoice_type": "",
        "hsn": hsn,
        "hsn_blank": hsn == "",
        "tax_rate": rate_key[0],
        "sgst_rate": sgst_rate,
        "cgst_rate": cgst_rate,
        "igst_rate": igst_rate,
        **totals,
    }
    if header:
        row.update(header)
    return row


# --------------------------------------------------------------------------
# Report builder
# --------------------------------------------------------------------------


def _posted_lines_queryset(from_date, to_date):
    return InvoiceLineItem.objects.filter(
        invoice__state=Invoice.STATE_POSTED,
        invoice__invoice_date__gte=from_date,
        invoice__invoice_date__lte=to_date,
    )


def _credit_note_lines_queryset(from_date, to_date):
    return CreditNoteLineItem.objects.filter(
        credit_note__note_date__gte=from_date,
        credit_note__note_date__lte=to_date,
    )


def _sum(expression, field=MONEY_FIELD, zero=ZERO):
    return Coalesce(Sum(expression), Value(zero), output_field=field)


def build_gstr1_report(from_date, to_date):
    """GSTR-1 HSN-wise report for POSTED invoices in [from_date, to_date].

    Returns Decimals and dates; serialize_gstr1_report() makes it JSON-safe.
    """
    seller = BusinessProfile.objects.first()

    invoices = list(
        Invoice.objects.filter(
            state=Invoice.STATE_POSTED,
            invoice_date__gte=from_date,
            invoice_date__lte=to_date,
        ).order_by("invoice_date", "invoice_number", "id")
    )
    lines_by_invoice = defaultdict(list)
    for line in _posted_lines_queryset(from_date, to_date).order_by("id").values(*LINE_FIELDS):
        lines_by_invoice[line["invoice_id"]].append(line)

    flags = []
    b2b_rows, b2cl_rows = [], []
    b2b_total = _totals(invoice_value=ZERO, invoice_count=0)
    b2cl_total = _totals(invoice_value=ZERO, invoice_count=0)
    b2cs_total = _totals(invoice_value=ZERO, invoice_count=0)
    b2cs_groups = {}
    nil_total = _totals()
    nil_breakdown = {
        (registered, supply): _totals()
        for registered in (True, False)
        for supply in (SUPPLY_LOCAL, SUPPLY_CENTRAL)
    }
    hsn_groups = {}
    split_mismatches = []
    line_mismatches = []
    mixed_invoices = []
    registered_without_gstin = []
    total_round_off = ZERO
    seller_state_code = _clean(seller.state_code) if seller else ""

    for invoice in invoices:
        lines = lines_by_invoice.get(invoice.id, [])
        gstin = _clean(invoice.customer_gstin_snapshot)
        registered = bool(gstin)
        supply_type = _invoice_supply_type(invoice, lines)
        total_round_off += invoice.round_off
        if supply_type == SUPPLY_MIXED:
            mixed_invoices.append(invoice.invoice_number)
        if (
            not registered
            and _clean(invoice.customer_registration_type_snapshot).lower() == "registered"
        ):
            registered_without_gstin.append(invoice.invoice_number)

        # Integrity of each stored line: tax heads add up to tax_amount and
        # taxable + tax = line_total. Reported, never corrected.
        for line in lines:
            heads = line["sgst_amount"] + line["cgst_amount"] + line["igst_amount"]
            if heads != line["tax_amount"] or line["taxable_value_snapshot"] + heads != line["line_total"]:
                line_mismatches.append(invoice.invoice_number)

        # HSN summary (Table 12): every line, nil-rated included.
        bucket = BUCKET_B2B if registered else BUCKET_B2C
        for line in lines:
            key = (bucket, _clean(line["hsn_sac_snapshot"]), _uqc(line["base_unit_snapshot"]), line["tax_rate"])
            entry = hsn_groups.setdefault(key, {"names": set(), "totals": _totals()})
            entry["names"].add(_clean(line["product_name_snapshot"]))
            _add(entry["totals"], _line_amounts(line))

        taxable_lines = [line for line in lines if not _is_nil(line)]
        nil_lines = [line for line in lines if _is_nil(line)]
        for line in nil_lines:
            amounts = _line_amounts(line)
            _add(nil_total, amounts)
            _add(nil_breakdown[(registered, _line_supply_type(line, invoice))], amounts)

        groups = _group_rows(taxable_lines)

        # Split check: this invoice's (HSN, rate) rows plus its nil lines
        # must equal the plain sum of its lines.
        invoice_wise = _totals()
        for line in lines:
            _add(invoice_wise, _line_amounts(line))
        split_sum = _totals()
        for _hsn, _rate, totals in groups:
            _add(split_sum, totals)
        for line in nil_lines:
            _add(split_sum, _line_amounts(line))
        if any(invoice_wise[key] != split_sum[key] for key in AMOUNT_KEYS):
            split_mismatches.append(invoice.invoice_number)

        if registered:
            section_rows, section_total, invoice_type = b2b_rows, b2b_total, INVOICE_TYPE_B2B
        elif supply_type == SUPPLY_CENTRAL and invoice.total_amount > B2CL_INVOICE_VALUE_THRESHOLD:
            section_rows, section_total, invoice_type = b2cl_rows, b2cl_total, INVOICE_TYPE_B2CL
        else:
            section_rows = None
            section_total, invoice_type = b2cs_total, INVOICE_TYPE_B2CS

        section_total["invoice_value"] += invoice.total_amount
        section_total["invoice_count"] += 1
        for _hsn, _rate, totals in groups:
            _add(section_total, totals)

        if section_rows is None:
            for line in taxable_lines:
                line_supply = _line_supply_type(line, invoice)
                pos = _clean(invoice.place_of_supply)
                if not pos and line_supply == SUPPLY_LOCAL:
                    pos = _clean(invoice.seller_state_code_snapshot) or seller_state_code
                key = (line_supply, pos, _rate_key(line))
                _add(b2cs_groups.setdefault(key, _totals()), _line_amounts(line))
            continue

        header = {
            "s_no": section_total["invoice_count"],
            "desc": invoice.customer_name_snapshot or ("" if registered else "Walk-in customer"),
            "gstin": gstin,
            "invoice_date": invoice.invoice_date,
            "invoice_no": invoice.invoice_number,
            "invoice_value": invoice.total_amount,
            "round_off": invoice.round_off,
            "supply_type": supply_type,
            "invoice_type": invoice_type,
            "nil_only": not groups and bool(nil_lines),
        }
        if not groups:
            # No taxable lines (all nil-rated, or no lines): keep the invoice
            # visible with its value; its lines are in the Nil Rated row.
            section_rows.append(_detail_row(hsn="", rate_key=(ZERO, ZERO, ZERO, ZERO), totals=_totals(), header=header))
            section_rows[-1]["hsn_blank"] = False
            continue
        for index, (hsn, rate_key, totals) in enumerate(groups):
            section_rows.append(
                _detail_row(hsn=hsn, rate_key=rate_key, totals=totals, header=header if index == 0 else None)
            )

    b2cs_rows = []
    for index, (supply, pos, rate_key) in enumerate(
        sorted(b2cs_groups, key=lambda k: (k[0] != SUPPLY_LOCAL, k[1], k[2])), start=1
    ):
        row = _detail_row(hsn="", rate_key=rate_key, totals=b2cs_groups[(supply, pos, rate_key)])
        row.update(
            {
                "s_no": index,
                "desc": f"B2C Small - {supply} - POS {pos or '-'} - {rate_key[0]}%",
                "supply_type": supply,
                "invoice_type": INVOICE_TYPE_B2CS,
                "place_of_supply": pos,
                "hsn_blank": False,
            }
        )
        b2cs_rows.append(row)

    export_total = _totals()
    advance_liability = _totals()
    advance_setoff = _totals()

    gross_total = _totals(
        invoice_value=b2b_total["invoice_value"] + b2cl_total["invoice_value"] + b2cs_total["invoice_value"],
        invoice_count=b2b_total["invoice_count"] + b2cl_total["invoice_count"] + b2cs_total["invoice_count"],
        round_off=total_round_off,
    )
    for part in (b2b_total, b2cl_total, b2cs_total, nil_total, export_total, advance_liability):
        _add(gross_total, part)
    _add(gross_total, advance_setoff, sign=-1)

    hsn_summary = _hsn_tables(hsn_groups)
    blank_hsn = _blank_hsn_audit(lines_by_invoice, {inv.id: inv for inv in invoices})
    credit_notes = _credit_note_section(from_date, to_date, seller_state_code)

    net_total = _totals(
        invoice_value=gross_total["invoice_value"] + credit_notes["total"]["invoice_value"],
    )
    _add(net_total, gross_total)
    _add(net_total, credit_notes["total"])

    hsn_net = _hsn_tables(_merge_hsn_groups(hsn_groups, credit_notes.pop("_hsn_groups")))

    reconciliation = _reconcile(
        from_date,
        to_date,
        gross_total=gross_total,
        hsn_total=hsn_summary["total"],
        sections=(b2b_total, b2cl_total, b2cs_total, nil_total),
        b2b_rows=b2b_rows,
        b2cl_rows=b2cl_rows,
        b2cs_rows=b2cs_rows,
        b2b_total=b2b_total,
        b2cl_total=b2cl_total,
        b2cs_total=b2cs_total,
        split_mismatches=split_mismatches,
        line_mismatches=line_mismatches,
        credit_notes=credit_notes,
    )

    if blank_hsn["line_count"]:
        flags.append(
            f"{blank_hsn['line_count']} invoice line(s) in {len(blank_hsn['products'])} product(s) have no HSN code. "
            "They are included in every total with a blank HSN. Fix the product master before filing."
        )
    if credit_notes["blank_hsn_lines"]:
        flags.append(f"{credit_notes['blank_hsn_lines']} credit-note line(s) have no HSN code on the original invoice line.")
    if mixed_invoices:
        flags.append(f"Invoices with both CGST/SGST and IGST lines: {', '.join(mixed_invoices)}.")
    if registered_without_gstin:
        flags.append(
            "Customers marked Registered but with no GSTIN on the invoice, reported as B2C: "
            + ", ".join(registered_without_gstin)
            + "."
        )
    if credit_notes["taxable_flags"]:
        flags.append(
            f"{len(credit_notes['taxable_flags'])} credit-note line(s) have a stored taxable value that differs "
            "from their share of the original invoice line. Review before filing (see Checks)."
        )
    if credit_notes["on_cancelled_invoices"]:
        flags.append(
            "Credit notes against invoices that are now cancelled: "
            + ", ".join(credit_notes["on_cancelled_invoices"])
            + "."
        )
    if not reconciliation["ok"]:
        flags.insert(0, "RECONCILIATION FAILED: the report does not tie to the posted invoices. DO NOT FILE.")

    return {
        "from": from_date,
        "to": to_date,
        "title": f"GSTR1 DETAILS FOR THE PERIOD {_ddmmyyyy(from_date)} TO {_ddmmyyyy(to_date)}",
        "seller": {
            "business_name": seller.business_name if seller else "",
            "address": seller.registered_address if seller else "",
            "gstin": seller.gstin if seller else "",
            "state_code": seller_state_code,
        },
        "columns": COLUMNS,
        "hsn_columns": HSN_COLUMNS,
        "status": "ok" if reconciliation["ok"] and not flags else "attention",
        "flags": flags,
        "b2b": {"rows": b2b_rows, "total": b2b_total},
        "b2cl": {"rows": b2cl_rows, "total": b2cl_total, "threshold": B2CL_INVOICE_VALUE_THRESHOLD},
        "b2cs": {"rows": b2cs_rows, "total": b2cs_total},
        "nil_rated": {
            "total": nil_total,
            "breakdown": [
                {"registered": registered, "supply_type": supply, **nil_breakdown[(registered, supply)]}
                for (registered, supply) in nil_breakdown
            ],
        },
        "export_invoices": export_total,
        "advance_liability": advance_liability,
        "advance_setoff": advance_setoff,
        "gross_total": gross_total,
        "credit_notes": credit_notes,
        "net_total": net_total,
        "hsn_summary": hsn_summary,
        "hsn_summary_net": hsn_net,
        "blank_hsn": blank_hsn,
        "reconciliation": reconciliation,
        "notes": _decision_notes(),
    }


def _hsn_entries(groups):
    """groups: {(hsn, uqc, rate): {"names", "totals"}} -> sorted rows and their total."""
    rows = []
    total = _totals()
    for hsn, uqc, rate in sorted(groups, key=lambda k: (_hsn_sort_key(k[0]), k[1], k[2])):
        entry = groups[(hsn, uqc, rate)]
        names = sorted(name for name in entry["names"] if name)
        description = ", ".join(names[:3]) + (f" +{len(names) - 3} more" if len(names) > 3 else "")
        rows.append({"hsn": hsn, "hsn_blank": hsn == "", "description": description, "uqc": uqc, "rate": rate, **entry["totals"]})
        _add(total, entry["totals"])
    return rows, total


def _hsn_tables(hsn_groups):
    """HSN tables for B2B, B2C and both together, from {(bucket, hsn, uqc, rate): entry}."""
    split = {BUCKET_B2B: {}, BUCKET_B2C: {}, None: {}}
    for (bucket, hsn, uqc, rate), entry in hsn_groups.items():
        for target in (split[bucket], split[None]):
            merged = target.setdefault((hsn, uqc, rate), {"names": set(), "totals": _totals()})
            merged["names"] |= entry["names"]
            _add(merged["totals"], entry["totals"])
    b2b, b2b_total = _hsn_entries(split[BUCKET_B2B])
    b2c, b2c_total = _hsn_entries(split[BUCKET_B2C])
    combined, total = _hsn_entries(split[None])
    return {"b2b": b2b, "b2c": b2c, "all": combined, "b2b_total": b2b_total, "b2c_total": b2c_total, "total": total}


def _merge_hsn_groups(*group_sets):
    merged = {}
    for groups in group_sets:
        for key, entry in groups.items():
            target = merged.setdefault(key, {"names": set(), "totals": _totals()})
            target["names"] |= entry["names"]
            _add(target["totals"], entry["totals"])
    return merged


def _blank_hsn_audit(lines_by_invoice, invoices_by_id):
    products = {}
    line_count = 0
    for invoice_id, lines in lines_by_invoice.items():
        invoice = invoices_by_id.get(invoice_id)
        for line in lines:
            if _clean(line["hsn_sac_snapshot"]):
                continue
            line_count += 1
            entry = products.setdefault(
                line["product_id"],
                {"product_id": line["product_id"], "name": "", "line_count": 0, "invoices": set(), "taxable": ZERO},
            )
            entry["name"] = _clean(line["product_name_snapshot"]) or entry["name"]
            entry["line_count"] += 1
            entry["taxable"] += line["taxable_value_snapshot"]
            if invoice is not None:
                entry["invoices"].add(invoice.invoice_number)
    current_hsn = dict(Product.objects.filter(pk__in=products).values_list("pk", "hsn_sac"))
    rows = []
    for product_id in sorted(products, key=lambda pk: (products[pk]["name"].lower(), pk)):
        entry = products[product_id]
        rows.append(
            {
                "product_id": product_id,
                "name": entry["name"],
                "current_hsn": _clean(current_hsn.get(product_id)),
                "line_count": entry["line_count"],
                "taxable": entry["taxable"],
                "invoices": sorted(entry["invoices"]),
            }
        )
    return {"line_count": line_count, "products": rows}


def _credit_note_section(from_date, to_date, seller_state_code):
    notes = list(
        CreditNote.objects.filter(note_date__gte=from_date, note_date__lte=to_date)
        .select_related("original_invoice")
        .order_by("note_date", "credit_note_number", "id")
    )
    lines_by_note = defaultdict(list)
    for line in (
        _credit_note_lines_queryset(from_date, to_date)
        .order_by("id")
        .values(
            "id",
            "credit_note_id",
            "quantity",
            "tax_rate",
            "cgst_rate",
            "sgst_rate",
            "igst_rate",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "tax_amount",
            "line_total",
            "invoice_line_item__hsn_sac_snapshot",
            "invoice_line_item__base_unit_snapshot",
            "invoice_line_item__product_name_snapshot",
            "invoice_line_item__taxable_value_snapshot",
            "invoice_line_item__base_quantity",
        )
    ):
        lines_by_note[line["credit_note_id"]].append(line)

    def amounts(line):
        sgst, cgst, igst = line["sgst_amount"], line["cgst_amount"], line["igst_amount"]
        return {
            "quantity": -line["quantity"],
            "amount": -line["line_total"],
            "taxable": -(line["line_total"] - line["tax_amount"]),
            "sgst": -sgst,
            "cgst": -cgst,
            "igst": -igst,
            "cess": ZERO,
            "total_gst": -(sgst + cgst + igst),
        }

    rows = []
    cdnr_total = _totals(invoice_value=ZERO, note_count=0)
    cdnur_total = _totals(invoice_value=ZERO, note_count=0)
    hsn_groups = {}
    taxable_flags = []
    on_cancelled = []
    blank_hsn_lines = 0
    for note in notes:
        invoice = note.original_invoice
        lines = lines_by_note.get(note.id, [])
        for line in lines:
            line["hsn_sac_snapshot"] = line["invoice_line_item__hsn_sac_snapshot"]
            if not _clean(line["hsn_sac_snapshot"]):
                blank_hsn_lines += 1
            original_qty = line["invoice_line_item__base_quantity"]
            stored_taxable = line["line_total"] - line["tax_amount"]
            if original_qty:
                share = (line["invoice_line_item__taxable_value_snapshot"] * line["quantity"] / original_qty).quantize(ZERO)
                if abs(stored_taxable - share) > CREDIT_NOTE_TAXABLE_TOLERANCE:
                    taxable_flags.append(
                        {
                            "credit_note_number": note.credit_note_number,
                            "invoice_no": invoice.invoice_number,
                            "stored_taxable": stored_taxable,
                            "original_line_share": share,
                        }
                    )
        if invoice.state == Invoice.STATE_CANCELLED:
            on_cancelled.append(note.credit_note_number)
        gstin = _clean(invoice.customer_gstin_snapshot)
        registered = bool(gstin)
        section_total = cdnr_total if registered else cdnur_total
        section_total["invoice_value"] -= note.total_amount
        section_total["note_count"] += 1
        bucket = BUCKET_B2B if registered else BUCKET_B2C
        for line in lines:
            key = (
                bucket,
                _clean(line["hsn_sac_snapshot"]),
                _uqc(line["invoice_line_item__base_unit_snapshot"]),
                line["tax_rate"],
            )
            entry = hsn_groups.setdefault(key, {"names": set(), "totals": _totals()})
            entry["names"].add(_clean(line["invoice_line_item__product_name_snapshot"]))
            _add(entry["totals"], amounts(line))

        groups = _group_rows(lines, amounts_of=amounts)
        header = {
            "s_no": cdnr_total["note_count"] + cdnur_total["note_count"],
            "desc": (invoice.customer_name_snapshot or "Walk-in customer"),
            "gstin": gstin,
            "invoice_date": note.note_date,
            "invoice_no": note.credit_note_number,
            "invoice_value": -note.total_amount,
            "round_off": -note.round_off,
            "supply_type": _invoice_supply_type(invoice, lines),
            "invoice_type": NOTE_TYPE_CDNR if registered else NOTE_TYPE_CDNUR,
            "original_invoice_no": invoice.invoice_number,
            "original_invoice_date": invoice.invoice_date,
        }
        if not groups:
            rows.append(_detail_row(hsn="", rate_key=(ZERO, ZERO, ZERO, ZERO), totals=_totals(), header=header))
            continue
        for index, (hsn, rate_key, totals) in enumerate(groups):
            rows.append(_detail_row(hsn=hsn, rate_key=rate_key, totals=totals, header=header if index == 0 else None))
            _add(section_total, totals)

    total = _totals(invoice_value=cdnr_total["invoice_value"] + cdnur_total["invoice_value"])
    _add(total, cdnr_total)
    _add(total, cdnur_total)
    total["note_count"] = cdnr_total["note_count"] + cdnur_total["note_count"]
    total["round_off"] = -sum((note.round_off for note in notes), ZERO)
    return {
        "included": True,
        "rows": rows,
        "cdnr_total": cdnr_total,
        "cdnur_total": cdnur_total,
        "total": total,
        "taxable_flags": taxable_flags,
        "on_cancelled_invoices": on_cancelled,
        "blank_hsn_lines": blank_hsn_lines,
        "_hsn_groups": hsn_groups,
    }


def _check(name, expected, actual):
    return {"check": name, "expected": expected, "actual": actual, "ok": expected == actual}


def _rows_sum(rows):
    total = _totals()
    for row in rows:
        _add(total, row)
    return total


def _reconcile(
    from_date,
    to_date,
    *,
    gross_total,
    hsn_total,
    sections,
    b2b_rows,
    b2cl_rows,
    b2cs_rows,
    b2b_total,
    b2cl_total,
    b2cs_total,
    split_mismatches,
    line_mismatches,
    credit_notes,
):
    """Compare the report with independent database aggregates."""
    line_agg = _posted_lines_queryset(from_date, to_date).aggregate(
        taxable=_sum("taxable_value_snapshot"),
        sgst=_sum("sgst_amount"),
        cgst=_sum("cgst_amount"),
        igst=_sum("igst_amount"),
        tax=_sum("tax_amount"),
        amount=_sum("line_total"),
        quantity=_sum("base_quantity", QUANTITY_FIELD, ZERO_QTY),
        lines=Count("id"),
    )
    invoice_agg = Invoice.objects.filter(
        state=Invoice.STATE_POSTED, invoice_date__gte=from_date, invoice_date__lte=to_date
    ).aggregate(
        value=_sum("total_amount"),
        round_off=_sum("round_off"),
        count=Count("id"),
    )
    checks = [
        _check("Gross Total taxable = sum of posted line taxable_value_snapshot", line_agg["taxable"], gross_total["taxable"]),
        _check("Gross Total SGST = sum of posted line sgst_amount", line_agg["sgst"], gross_total["sgst"]),
        _check("Gross Total CGST = sum of posted line cgst_amount", line_agg["cgst"], gross_total["cgst"]),
        _check("Gross Total IGST = sum of posted line igst_amount", line_agg["igst"], gross_total["igst"]),
        _check("Gross Total GST = sum of posted line tax_amount", line_agg["tax"], gross_total["total_gst"]),
        _check("Gross Total amount = sum of posted line line_total", line_agg["amount"], gross_total["amount"]),
        _check("Gross Total quantity = sum of posted line base_quantity", line_agg["quantity"], gross_total["quantity"]),
        _check("Gross invoice value = sum of posted invoice total_amount", invoice_agg["value"], gross_total["invoice_value"]),
        _check(
            "Gross invoice value = taxable + GST + round-off",
            gross_total["invoice_value"],
            gross_total["taxable"] + gross_total["total_gst"] + invoice_agg["round_off"],
        ),
        _check("Invoices reported = posted invoices in period", invoice_agg["count"], gross_total["invoice_count"]),
    ]
    section_sum = _totals()
    for part in sections:
        _add(section_sum, part)
    for key in ("taxable", "sgst", "cgst", "igst", "total_gst", "quantity"):
        checks.append(_check(f"B2B + B2CL + B2CS + Nil {key} = Gross Total {key}", gross_total[key], section_sum[key]))
    for label, rows, total in (("B2B", b2b_rows, b2b_total), ("B2C Large", b2cl_rows, b2cl_total), ("B2C Small", b2cs_rows, b2cs_total)):
        row_sum = _rows_sum(rows)
        for key in ("taxable", "total_gst", "amount"):
            checks.append(_check(f"{label} rows {key} = {label} subtotal {key}", total[key], row_sum[key]))
    b2b_value = sum((row["invoice_value"] for row in b2b_rows if row["first_row"]), ZERO)
    checks.append(_check("B2B subtotal invoice value = sum of B2B invoice values", b2b_total["invoice_value"], b2b_value))
    for key in ("taxable", "sgst", "cgst", "igst", "amount", "quantity"):
        checks.append(_check(f"HSN summary {key} = Gross Total {key}", gross_total[key], hsn_total[key]))
    checks.append(_check("Invoices whose (HSN, rate) rows differ from their invoice-wise totals", 0, len(split_mismatches)))
    checks.append(
        _check("Posted lines where CGST+SGST+IGST != tax_amount or taxable + tax != line_total", 0, len(line_mismatches))
    )

    cn_agg = _credit_note_lines_queryset(from_date, to_date).aggregate(
        amount=_sum("line_total"),
        tax=_sum("tax_amount"),
        sgst=_sum("sgst_amount"),
        cgst=_sum("cgst_amount"),
        igst=_sum("igst_amount"),
    )
    cn_value = CreditNote.objects.filter(note_date__gte=from_date, note_date__lte=to_date).aggregate(value=_sum("total_amount"))["value"]
    cn_total = credit_notes["total"]
    checks += [
        _check("Credit notes taxable = -(sum of note line_total - tax_amount)", -(cn_agg["amount"] - cn_agg["tax"]), cn_total["taxable"]),
        _check("Credit notes SGST = -sum of note sgst_amount", -cn_agg["sgst"], cn_total["sgst"]),
        _check("Credit notes CGST = -sum of note cgst_amount", -cn_agg["cgst"], cn_total["cgst"]),
        _check("Credit notes IGST = -sum of note igst_amount", -cn_agg["igst"], cn_total["igst"]),
        _check("Credit notes value = -sum of note total_amount", -cn_value, cn_total["invoice_value"]),
    ]

    return {
        "ok": all(check["ok"] for check in checks),
        "checks": checks,
        "posted_line_count": line_agg["lines"],
        "split_mismatch_invoices": split_mismatches,
        "line_mismatch_invoices": sorted(set(line_mismatches)),
    }


def _decision_notes():
    return [
        "Credit notes: INCLUDED. Credit notes dated in the period are listed below the Gross Total as negative "
        "adjustments (Table 9B: CDNR for registered customers, Unregistered for the rest), from the stored "
        "credit-note line amounts. Gross Total is sales only; Net Total deducts the credit notes.",
        "HSN Summary: sales are shown gross. The 'net of credit notes' table deducts credit notes issued in the "
        "period; confirm with the CA which one is filed in Table 12.",
        "Quantity is in each product's base unit (see UQC in the HSN Summary).",
        "Amount = taxable value + GST of the row. Invoice Value is the invoice total and includes the invoice's "
        "round-off; round-off is never part of taxable value.",
        "B2C Large (Table 5) lists inter-state invoices to unregistered customers above Rs 1,00,000 invoice-wise. "
        "All other B2C sales are consolidated by Local/Central, place of supply and rate (Table 7).",
        "Nil Rated/Exempted: lines billed at 0% GST, reported in that row (Table 8) and not in the B2B/B2C rows.",
        "Export invoices, advances and cess are not recorded in StockBill and are shown as 0.00.",
        "Every figure is a stored invoice snapshot; GST is never recomputed.",
    ]


# --------------------------------------------------------------------------
# JSON
# --------------------------------------------------------------------------


def serialize_gstr1_report(value):
    """Decimals to strings ('-0.00' becomes '0.00'), dates to ISO, sets to lists."""
    if isinstance(value, Decimal):
        return str(abs(value) if value == 0 else value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, dict):
        return {key: serialize_gstr1_report(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [serialize_gstr1_report(item) for item in value]
    return value


# --------------------------------------------------------------------------
# Excel (Marg GST_DETAIL layout)
# --------------------------------------------------------------------------

# 1-based columns of the detail sheet.
_COL = {name: index for index, name in enumerate(COLUMNS, start=1)}
_DETAIL_NUMBER_KEYS = (
    ("Quantity", "quantity"),
    ("Amount", "amount"),
    ("Taxable Amount", "taxable"),
    ("SGST Amt", "sgst"),
    ("CGST Amt", "cgst"),
    ("IGST Amt", "igst"),
    ("Cess", "cess"),
    ("Total GST", "total_gst"),
)
_DETAIL_RATE_KEYS = (("SGST %", "sgst_rate"), ("CGST %", "cgst_rate"), ("IGST %", "igst_rate"))
_MONEY_FORMAT = "#,##0.00;-#,##0.00;0.00"
_QTY_FORMAT = "#,##0.###;-#,##0.###;0"
_RATE_FORMAT = "0.00"


def _indian_number(value):
    """1,00,000 style grouping for whole rupees."""
    digits = str(int(value))
    if len(digits) <= 3:
        return digits
    head, tail = digits[:-3], digits[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return ",".join(groups + [tail])


def _number(value):
    # float(-0.0) shows as "-0.00" in some viewers.
    return float(value) + 0.0


class _Styles:
    def __init__(self):
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

        thin = Side(style="thin", color="D4DED6")
        self.title = Font(name="Calibri", size=14, bold=True, color="1E382B")
        self.bold = Font(name="Calibri", size=11, bold=True, color="1E382B")
        self.meta = Font(name="Calibri", size=10, color="2C4D3B")
        self.data = Font(name="Calibri", size=10)
        self.header = Font(name="Calibri", size=10, bold=True, color="1E382B")
        self.total = Font(name="Calibri", size=10, bold=True, color="1E382B")
        self.alert = Font(name="Calibri", size=11, bold=True, color="9C0006")
        self.ok = Font(name="Calibri", size=11, bold=True, color="1E6B3A")
        self.header_fill = PatternFill(start_color="E6EFE9", end_color="E6EFE9", fill_type="solid")
        self.section_fill = PatternFill(start_color="DCE8E0", end_color="DCE8E0", fill_type="solid")
        self.total_fill = PatternFill(start_color="F2F6F3", end_color="F2F6F3", fill_type="solid")
        self.alert_fill = PatternFill(start_color="FFC7CE", end_color="FFC7CE", fill_type="solid")
        self.border = Border(left=thin, right=thin, top=thin, bottom=thin)
        self.total_border = Border(
            left=thin, right=thin, top=Side(style="thin", color="2C4D3B"), bottom=Side(style="double", color="2C4D3B")
        )
        self.left = Alignment(horizontal="left", vertical="center")
        self.wrap = Alignment(horizontal="left", vertical="top", wrap_text=True)
        self.center = Alignment(horizontal="center", vertical="center")
        self.header_align = Alignment(horizontal="center", vertical="center", wrap_text=True)
        self.right = Alignment(horizontal="right", vertical="center")


def _write_header_block(ws, report, styles, subtitle):
    seller = report["seller"]
    ws.cell(row=1, column=1, value=seller["business_name"]).font = styles.title
    address = ", ".join(part.strip() for part in (seller["address"] or "").splitlines() if part.strip())
    ws.cell(row=2, column=1, value=address).font = styles.meta
    ws.cell(row=3, column=1, value=f"GSTIN : {seller['gstin']}").font = styles.bold
    ws.cell(row=4, column=1, value=report["title"]).font = styles.bold
    ws.cell(row=5, column=1, value=subtitle).font = styles.meta
    row = 6
    if report["reconciliation"]["ok"]:
        cell = ws.cell(
            row=row,
            column=1,
            value=f"Reconciliation: all {len(report['reconciliation']['checks'])} checks tie to the posted invoices.",
        )
        cell.font = styles.ok
        row += 1
    for flag in report["flags"]:
        cell = ws.cell(row=row, column=1, value=f"ATTENTION: {flag}")
        cell.font = styles.alert
        cell.fill = styles.alert_fill
        row += 1
    ws.cell(row=row, column=1, value=report["notes"][0]).font = styles.meta
    return row + 2


def _write_column_headers(ws, row, columns, styles):
    for index, name in enumerate(columns, start=1):
        cell = ws.cell(row=row, column=index, value=name)
        cell.font = styles.header
        cell.fill = styles.header_fill
        cell.border = styles.border
        cell.alignment = styles.header_align


def _write_section_title(ws, row, text, styles, width=len(COLUMNS)):
    for column in range(1, width + 1):
        ws.cell(row=row, column=column).fill = styles.section_fill
    ws.cell(row=row, column=1, value=text).font = styles.bold
    return row + 1


def _write_detail_row(ws, row, data, styles):
    values = {
        "S.No": data.get("s_no"),
        "Desc": data.get("desc") or "",
        "GSTIN": data.get("gstin") or "",
        "Invoice No.": data.get("invoice_no") or "",
        "Local/Central": data.get("supply_type") or "",
        "Invoice Type": data.get("invoice_type") or "",
        "HSN Code": data.get("hsn") or ("BLANK HSN" if data.get("hsn_blank") else ""),
    }
    if data.get("original_invoice_no"):
        values["Desc"] = f"{values['Desc']} [against {data['original_invoice_no']}]"
    for name, value in values.items():
        cell = ws.cell(row=row, column=_COL[name], value=value)
        cell.font = styles.data
        cell.border = styles.border
        cell.alignment = styles.left if name in ("Desc", "Invoice Type") else styles.center
        cell.number_format = "@" if name in ("HSN Code", "GSTIN", "Invoice No.") else cell.number_format
    if data.get("hsn_blank"):
        hsn_cell = ws.cell(row=row, column=_COL["HSN Code"])
        hsn_cell.fill = styles.alert_fill
        hsn_cell.font = styles.alert
    date_cell = ws.cell(row=row, column=_COL["Invoice Date"], value=data.get("invoice_date"))
    date_cell.number_format = "DD/MM/YYYY"
    date_cell.font = styles.data
    date_cell.border = styles.border
    date_cell.alignment = styles.center
    value_cell = ws.cell(row=row, column=_COL["Invoice Value"])
    value_cell.border = styles.border
    if data.get("invoice_value") is not None:
        value_cell.value = _number(data["invoice_value"])
        value_cell.number_format = _MONEY_FORMAT
        value_cell.font = styles.data
        value_cell.alignment = styles.right
    show_rates = not data.get("nil_only")
    for name, key in _DETAIL_RATE_KEYS:
        cell = ws.cell(row=row, column=_COL[name])
        cell.border = styles.border
        if show_rates and data.get(key) is not None:
            cell.value = _number(data[key])
            cell.number_format = _RATE_FORMAT
            cell.font = styles.data
            cell.alignment = styles.right
    for name, key in _DETAIL_NUMBER_KEYS:
        cell = ws.cell(row=row, column=_COL[name], value=_number(data[key]))
        cell.number_format = _QTY_FORMAT if key == "quantity" else _MONEY_FORMAT
        cell.font = styles.data
        cell.border = styles.border
        cell.alignment = styles.right
    return row + 1


def _write_total_row(ws, row, label, totals, styles, *, invoice_value=True, fill=None):
    for column in range(1, len(COLUMNS) + 1):
        cell = ws.cell(row=row, column=column)
        cell.font = styles.total
        cell.fill = fill or styles.total_fill
        cell.border = styles.total_border
    ws.cell(row=row, column=_COL["Desc"], value=label).alignment = styles.left
    if invoice_value and totals.get("invoice_value") is not None:
        cell = ws.cell(row=row, column=_COL["Invoice Value"], value=_number(totals["invoice_value"]))
        cell.number_format = _MONEY_FORMAT
        cell.alignment = styles.right
    for name, key in _DETAIL_NUMBER_KEYS:
        cell = ws.cell(row=row, column=_COL[name], value=_number(totals[key]))
        cell.number_format = _QTY_FORMAT if key == "quantity" else _MONEY_FORMAT
        cell.alignment = styles.right
    return row + 1


def _write_detail_sheet(ws, report, styles):
    from openpyxl.utils import get_column_letter

    ws.title = "GSTR1 Detail"
    row = _write_header_block(ws, report, styles, "Sales register, HSN-wise (Marg GST_DETAIL layout)")
    header_row = row
    _write_column_headers(ws, header_row, COLUMNS, styles)
    ws.row_dimensions[header_row].height = 30
    row += 1

    row = _write_section_title(ws, row, "B2B INVOICES (Table 4A)", styles)
    for data in report["b2b"]["rows"]:
        row = _write_detail_row(ws, row, data, styles)
    row = _write_total_row(ws, row, f"B2B Total ({report['b2b']['total']['invoice_count']} invoices)", report["b2b"]["total"], styles)

    threshold = _indian_number(report["b2cl"]["threshold"])
    row = _write_section_title(
        ws, row, f"B2C LARGE (Table 5) - inter-state, unregistered, invoice value above Rs {threshold}", styles
    )
    for data in report["b2cl"]["rows"]:
        row = _write_detail_row(ws, row, data, styles)
    row = _write_total_row(
        ws, row, f"B2C Large Total ({report['b2cl']['total']['invoice_count']} invoices)", report["b2cl"]["total"], styles
    )

    row = _write_section_title(ws, row, "B2C SMALL (Table 7) - consolidated by Local/Central, place of supply and rate", styles)
    for data in report["b2cs"]["rows"]:
        row = _write_detail_row(ws, row, data, styles)
    row = _write_total_row(
        ws, row, f"B2C Small Total ({report['b2cs']['total']['invoice_count']} invoices)", report["b2cs"]["total"], styles
    )

    row += 1
    row = _write_total_row(ws, row, "Nil Rated/Exempted", report["nil_rated"]["total"], styles, invoice_value=False)
    row = _write_total_row(ws, row, "Export Invoices", report["export_invoices"], styles, invoice_value=False)
    row = _write_total_row(ws, row, "Tax Liability on Advance", report["advance_liability"], styles, invoice_value=False)
    row = _write_total_row(ws, row, "Set-off Tax on Advance", report["advance_setoff"], styles, invoice_value=False)
    gross = report["gross_total"]
    row = _write_total_row(ws, row, f"Gross Total ({gross['invoice_count']} invoices)", gross, styles)
    memo = ws.cell(
        row=row,
        column=_COL["Desc"],
        value=f"Invoice Value includes invoice round-off of {gross['round_off']:,.2f} (not part of taxable value).",
    )
    memo.font = styles.meta
    row += 2

    credit = report["credit_notes"]
    row = _write_section_title(
        ws,
        row,
        "CREDIT NOTES ISSUED IN THE PERIOD (Table 9B CDNR / CDNUR) - INCLUDED as negative adjustments",
        styles,
    )
    for data in credit["rows"]:
        row = _write_detail_row(ws, row, data, styles)
    row = _write_total_row(ws, row, f"Credit Notes - Registered (CDNR) ({credit['cdnr_total']['note_count']})", credit["cdnr_total"], styles)
    row = _write_total_row(
        ws, row, f"Credit Notes - Unregistered ({credit['cdnur_total']['note_count']})", credit["cdnur_total"], styles
    )
    row = _write_total_row(ws, row, f"Credit Notes Total ({credit['total']['note_count']})", credit["total"], styles)
    row += 1
    _write_total_row(ws, row, "Net Total (Gross Total less Credit Notes)", report["net_total"], styles)

    ws.freeze_panes = ws.cell(row=header_row + 1, column=3)
    widths = [6, 34, 18, 12, 14, 14, 10, 18, 12, 10, 14, 14, 8, 12, 8, 12, 8, 12, 8, 12]
    for index, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(index)].width = width


def _write_hsn_table(ws, row, title, entries, total, styles):
    row = _write_section_title(ws, row, title, styles, width=len(HSN_COLUMNS))
    _write_column_headers(ws, row, HSN_COLUMNS, styles)
    row += 1
    for entry in entries:
        values = [
            entry["hsn"] or "BLANK HSN",
            entry["description"],
            entry["uqc"],
            _number(entry["quantity"]),
            _number(entry["amount"]),
            _number(entry["rate"]),
            _number(entry["taxable"]),
            _number(entry["igst"]),
            _number(entry["cgst"]),
            _number(entry["sgst"]),
            _number(entry["cess"]),
        ]
        for column, value in enumerate(values, start=1):
            cell = ws.cell(row=row, column=column, value=value)
            cell.font = styles.data
            cell.border = styles.border
            if column == 1:
                cell.number_format = "@"
            elif column == 4:
                cell.number_format = _QTY_FORMAT
            elif column == 6:
                cell.number_format = _RATE_FORMAT
            elif column > 4:
                cell.number_format = _MONEY_FORMAT
        if entry["hsn_blank"]:
            ws.cell(row=row, column=1).fill = styles.alert_fill
            ws.cell(row=row, column=1).font = styles.alert
        row += 1
    totals = ["Total", "", "", total["quantity"], total["amount"], None, total["taxable"], total["igst"], total["cgst"], total["sgst"], total["cess"]]
    for column, value in enumerate(totals, start=1):
        cell = ws.cell(row=row, column=column, value=_number(value) if isinstance(value, Decimal) else value)
        cell.font = styles.total
        cell.fill = styles.total_fill
        cell.border = styles.total_border
        if isinstance(value, Decimal):
            cell.number_format = _QTY_FORMAT if column == 4 else _MONEY_FORMAT
    return row + 2


def _write_hsn_sheet(ws, report, styles):
    from openpyxl.utils import get_column_letter

    ws.title = "HSN Summary"
    row = _write_header_block(ws, report, styles, "HSN-wise summary of outward supplies (GSTR-1 Table 12)")
    sales = report["hsn_summary"]
    row = _write_hsn_table(ws, row, "HSN SUMMARY - B2B (sales)", sales["b2b"], sales["b2b_total"], styles)
    row = _write_hsn_table(ws, row, "HSN SUMMARY - B2C (sales)", sales["b2c"], sales["b2c_total"], styles)
    row = _write_hsn_table(ws, row, "HSN SUMMARY - ALL SALES, B2B + B2C (ties to Gross Total)", sales["all"], sales["total"], styles)
    net = report["hsn_summary_net"]
    row = _write_hsn_table(ws, row, "HSN SUMMARY - B2B, NET OF CREDIT NOTES IN PERIOD", net["b2b"], net["b2b_total"], styles)
    _write_hsn_table(ws, row, "HSN SUMMARY - B2C, NET OF CREDIT NOTES IN PERIOD", net["b2c"], net["b2c_total"], styles)
    widths = [14, 44, 14, 12, 14, 8, 14, 12, 12, 12, 8]
    for index, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(index)].width = width


def _format_check_value(value):
    if isinstance(value, Decimal):
        return f"{value:,.2f}" if value.as_tuple().exponent >= -2 else f"{value:,.3f}"
    return value


def _write_checks_sheet(ws, report, styles):
    from openpyxl.utils import get_column_letter

    ws.title = "Checks"
    row = _write_header_block(ws, report, styles, "Reconciliation, blank-HSN audit and reporting decisions")

    row = _write_section_title(ws, row, "RECONCILIATION (report vs posted invoice snapshots)", styles, width=4)
    _write_column_headers(ws, row, ["Check", "Expected (database)", "Report", "Result"], styles)
    row += 1
    for check in report["reconciliation"]["checks"]:
        values = [check["check"], _format_check_value(check["expected"]), _format_check_value(check["actual"]), "TIES" if check["ok"] else "DOES NOT TIE"]
        for column, value in enumerate(values, start=1):
            cell = ws.cell(row=row, column=column, value=value)
            cell.font = styles.data if check["ok"] or column < 4 else styles.alert
            cell.border = styles.border
            if column in (2, 3):
                cell.alignment = styles.right
        if not check["ok"]:
            ws.cell(row=row, column=4).fill = styles.alert_fill
        row += 1
    row += 1

    blank = report["blank_hsn"]
    row = _write_section_title(
        ws, row, f"BLANK HSN AUDIT - {blank['line_count']} posted line(s) with no HSN in the period", styles, width=6
    )
    if blank["products"]:
        _write_column_headers(ws, row, ["Product ID", "Product", "HSN now in product master", "Lines", "Taxable", "Invoices"], styles)
        row += 1
        for product in blank["products"]:
            values = [
                product["product_id"],
                product["name"],
                product["current_hsn"] or "(still blank)",
                product["line_count"],
                _number(product["taxable"]),
                ", ".join(product["invoices"]),
            ]
            for column, value in enumerate(values, start=1):
                cell = ws.cell(row=row, column=column, value=value)
                cell.font = styles.data
                cell.border = styles.border
                if column == 5:
                    cell.number_format = _MONEY_FORMAT
            row += 1
    else:
        ws.cell(row=row, column=1, value="No posted lines with a blank HSN in this period.").font = styles.ok
        row += 1
    row += 1

    row = _write_section_title(ws, row, "NIL RATED / EXEMPTED BREAKDOWN (Table 8)", styles, width=4)
    _write_column_headers(ws, row, ["Supply", "Quantity", "Amount", "Taxable"], styles)
    row += 1
    for part in report["nil_rated"]["breakdown"]:
        label = f"{'Registered' if part['registered'] else 'Unregistered'} - {part['supply_type']}"
        for column, value in enumerate([label, _number(part["quantity"]), _number(part["amount"]), _number(part["taxable"])], start=1):
            cell = ws.cell(row=row, column=column, value=value)
            cell.font = styles.data
            cell.border = styles.border
            if column > 1:
                cell.number_format = _QTY_FORMAT if column == 2 else _MONEY_FORMAT
        row += 1
    row += 1

    flags = report["credit_notes"]["taxable_flags"]
    if flags:
        row = _write_section_title(ws, row, "CREDIT-NOTE LINES TO REVIEW (stored taxable vs share of original line)", styles, width=4)
        _write_column_headers(ws, row, ["Credit Note", "Invoice", "Stored taxable", "Share of original line"], styles)
        row += 1
        for flag in flags:
            values = [flag["credit_note_number"], flag["invoice_no"], _number(flag["stored_taxable"]), _number(flag["original_line_share"])]
            for column, value in enumerate(values, start=1):
                cell = ws.cell(row=row, column=column, value=value)
                cell.font = styles.data
                cell.border = styles.border
            row += 1
        row += 1

    row = _write_section_title(ws, row, "REPORTING DECISIONS", styles, width=4)
    for note in report["notes"]:
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
        cell = ws.cell(row=row, column=1, value=note)
        cell.alignment = styles.wrap
        cell.font = styles.data
        ws.row_dimensions[row].height = 30
        row += 1

    for index, width in enumerate([70, 20, 20, 16, 14, 40], start=1):
        ws.column_dimensions[get_column_letter(index)].width = width


def build_gstr1_xlsx(report):
    """The CA's workbook: detail sheet, HSN summary, checks. Takes build_gstr1_report() output."""
    import io

    import openpyxl

    workbook = openpyxl.Workbook()
    styles = _Styles()
    _write_detail_sheet(workbook.active, report, styles)
    _write_hsn_sheet(workbook.create_sheet(), report, styles)
    _write_checks_sheet(workbook.create_sheet(), report, styles)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


# --------------------------------------------------------------------------
# Views
# --------------------------------------------------------------------------


def _report_range(request):
    from .reports import _date_range

    return _date_range(request, required=True)


class Gstr1HsnReportView(APIView):
    """GSTR-1 HSN-wise Sales GST report (JSON)."""

    permission_classes = [IsStaffUser]

    def get(self, request):
        try:
            from_date, to_date = _report_range(request)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        report = build_gstr1_report(from_date, to_date)
        return Response(serialize_gstr1_report(report), status=status.HTTP_200_OK)


class Gstr1HsnReportExportView(APIView):
    """GSTR-1 HSN-wise Sales GST report as an Excel workbook in the Marg layout."""

    permission_classes = [IsStaffUser]

    def get(self, request):
        try:
            from_date, to_date = _report_range(request)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        report = build_gstr1_report(from_date, to_date)
        filename = f"gstr1-hsn-{from_date:%Y%m%d}-{to_date:%Y%m%d}.xlsx"
        response = HttpResponse(
            build_gstr1_xlsx(report),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response
