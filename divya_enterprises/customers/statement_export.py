"""Printable customer statement of account (.xlsx).

The mirror image of inventory.supplier_ledger.build_supplier_statement_xlsx:
same layout and styling, built from the authoritative running-balance ledger
in customers.views._customer_statement. Balance > 0 means the customer owes
the shop (Due); balance < 0 means the customer has paid ahead (Advance).
"""

import io
from datetime import date
from decimal import Decimal

from django.utils import timezone

from billing.models import BusinessProfile

TYPE_LABELS = {
    "OPENING": "Opening balance",
    "INVOICE": "Invoice",
    "PAYMENT": "Payment",
    "PAYMENT_REVERSAL": "Payment reversal",
    "CREDIT_NOTE": "Credit note",
    "DEBIT_NOTE": "Debit note",
}
SIGN_CONVENTION = "Balance > 0 = Due (the customer owes you); balance < 0 = Advance (the customer has paid ahead)."


def business_header():
    profile = BusinessProfile.objects.first()
    return {
        "business_name": profile.business_name if profile else "",
        "gstin": profile.gstin if profile else "",
        "registered_address": profile.registered_address if profile else "",
        "phone": profile.phone if profile else "",
    }


def balance_text(balance):
    balance = Decimal(balance or 0)
    if balance == 0:
        return "0.00 (Settled)"
    return f"{abs(balance):,.2f} {'Due' if balance > 0 else 'Advance'}"


def _fmt_date(value):
    if not value:
        return ""
    if isinstance(value, str):
        value = date.fromisoformat(value)
    return value.strftime("%d-%m-%Y")


def build_customer_statement_xlsx(customer, statement, business):
    import openpyxl
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Customer Statement"

    title_font = Font(name="Calibri", size=14, bold=True, color="1E382B")
    subtitle_font = Font(name="Calibri", size=11, bold=True, color="2C4D3B")
    meta_font = Font(name="Calibri", size=10, italic=True, color="55695E")
    label_font = Font(name="Calibri", size=10, bold=True, color="55695E")
    header_font = Font(name="Calibri", size=10, bold=True, color="1E382B")
    header_fill = PatternFill(start_color="E6EFE9", end_color="E6EFE9", fill_type="solid")
    data_font = Font(name="Calibri", size=10)
    total_font = Font(name="Calibri", size=10, bold=True, color="1E382B")
    total_fill = PatternFill(start_color="F2F6F3", end_color="F2F6F3", fill_type="solid")
    thin = Side(style="thin", color="D4DED6")
    thin_border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_border = Border(
        left=Side(style="thin", color="B0C4B8"), right=Side(style="thin", color="B0C4B8"),
        top=Side(style="medium", color="2C4D3B"), bottom=Side(style="medium", color="2C4D3B"),
    )
    total_border = Border(left=thin, right=thin, top=Side(style="thin", color="2C4D3B"), bottom=Side(style="double", color="2C4D3B"))
    money_format = "#,##0.00"

    ws["A1"] = business.get("business_name") or ""
    ws["A1"].font = title_font
    header_bits = [bit for bit in [business.get("registered_address"), business.get("gstin") and f"GSTIN {business['gstin']}", business.get("phone")] if bit]
    ws["A2"] = " · ".join(header_bits)
    ws["A2"].font = meta_font
    ws["A3"] = "CUSTOMER STATEMENT OF ACCOUNT"
    ws["A3"].font = subtitle_font

    address = customer.billing_address or ""
    extra = [bit for bit in [customer.state, customer.pincode] if bit and bit not in address]
    details = [
        ("Customer", customer.name),
        ("GSTIN", customer.gstin or "Not recorded"),
        ("Contact", customer.contact_info or ""),
        ("Address", ", ".join(bit for bit in [address, *extra] if bit)),
        ("Period", f"{_fmt_date(statement['from']) or 'Start'} to {_fmt_date(statement['to']) or _fmt_date(timezone.localdate())}"),
        ("Generated", timezone.localtime().strftime("%d-%m-%Y %H:%M")),
    ]
    row = 5
    for label, value in details:
        ws.cell(row=row, column=1, value=label).font = label_font
        ws.cell(row=row, column=2, value=value).font = data_font
        row += 1

    header_row = row + 1
    headers = ["DATE", "TYPE", "REFERENCE", "DEBIT (BILLED)", "CREDIT (RECEIVED)", "BALANCE", "DUE / ADVANCE"]
    for col, text in enumerate(headers, 1):
        cell = ws.cell(row=header_row, column=col, value=text)
        cell.font = header_font
        cell.fill = header_fill
        cell.border = header_border
        cell.alignment = Alignment(horizontal="center", vertical="center")

    current = header_row + 1

    def write_row(values, font=data_font, fill=None, border=thin_border):
        nonlocal current
        for col, value in enumerate(values, 1):
            cell = ws.cell(row=current, column=col, value=value)
            cell.font = font
            cell.border = border
            if fill is not None:
                cell.fill = fill
            if col in (4, 5, 6) and isinstance(value, (int, float, Decimal)):
                cell.number_format = money_format
                cell.alignment = Alignment(horizontal="right")
        current += 1

    total_debit = Decimal("0.00")
    total_credit = Decimal("0.00")
    if statement["from"]:
        opening = statement["opening_balance"]
        write_row([_fmt_date(statement["from"]), "Brought forward", "Balance of earlier entries", None, None, float(opening), balance_text(opening)])
    for entry in statement["entries"]:
        debit = entry["debit"]
        credit = entry["credit"]
        total_debit += Decimal(debit or 0)
        total_credit += Decimal(credit or 0)
        write_row([
            _fmt_date(entry["date"]), TYPE_LABELS.get(entry["type"], entry["type"]), entry["reference"],
            float(debit) if debit is not None else None,
            float(credit) if credit is not None else None,
            float(entry["balance"]), balance_text(entry["balance"]),
        ])
    closing = statement["closing_balance"]
    write_row(
        ["", "CLOSING", "", float(total_debit), float(total_credit), float(closing), balance_text(closing)],
        font=total_font, fill=total_fill, border=total_border,
    )
    if statement["to"] and statement["current_balance"] != closing:
        current_balance = statement["current_balance"]
        write_row(["", "CURRENT OUTSTANDING", "All entries to date", None, None, float(current_balance), balance_text(current_balance)], font=total_font)
    ws.cell(row=current + 1, column=1, value=SIGN_CONVENTION).font = meta_font

    for letter, width in {"A": 12, "B": 22, "C": 52, "D": 18, "E": 18, "F": 16, "G": 22}.items():
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = f"A{header_row + 1}"

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()
