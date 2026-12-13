"""GSTR-1 HSN-wise Sales GST report (billing/gstr1.py) and its Marg-layout export.

The fixture period is built from exact line snapshots so every expected figure
below is worked out by hand from the fixture, not taken from the code under test:

  A1  ALPHA (GSTIN, local)    4820@18 x2 products, 9608@12, 4820@12, 1006@0 (nil)
  A2  GAMMA (GSTIN, inter)    9608@12 IGST, blank HSN@18 IGST, round-off -0.70
  A3  ALPHA (GSTIN, local)    4820@18, round-off +0.08
  W1  walk-in (local)         4820@18, blank HSN@18
  W2  walk-in (local)         9608@12, 1006@0 (nil)
  D1  DELTA (no GSTIN, inter) 4820@18, value 177000 -> B2C Large
  D2  DELTA (no GSTIN, inter) 9608@12 -> B2C Small, POS 29
  plus a CANCELLED, a DRAFT and an out-of-period POSTED invoice (all excluded)
  credit notes: CN1 on A1 (2 x 4820@18), CN2 on W1 (the blank-HSN line)
"""

import datetime
import io
from decimal import Decimal as D

import openpyxl
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from billing.gstr1 import (
    B2CL_INVOICE_VALUE_THRESHOLD,
    COLUMNS,
    build_gstr1_report,
    build_gstr1_xlsx,
    serialize_gstr1_report,
)
from billing.models import BusinessProfile, CreditNote, CreditNoteLineItem, Invoice, InvoiceLineItem
from billing.services import create_credit_note, create_invoice
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

TODAY = timezone.localdate()
PERIOD = (TODAY - datetime.timedelta(days=10), TODAY)


def day(offset):
    return TODAY - datetime.timedelta(days=offset)


class Gstr1Fixture:
    @classmethod
    def make_profile(cls):
        cls.seller = BusinessProfile.objects.create(
            business_name="GSTR1 TEST TRADERS",
            gstin="27AAAAA0000A1Z5",
            registered_address="Shop 1\nMain Road\nMumbai 400001",
            state="Maharashtra",
            state_code="27",
        )

    @classmethod
    def make_products(cls):
        rates = {rate: TaxRate.objects.create(name=f"GST {rate}% G1", rate=D(rate)) for rate in ("18.00", "12.00", "0.00")}
        make = lambda name, hsn, rate: Product.objects.create(
            name=name, base_unit=Product.UNIT_PIECE, tax=rates[rate], hsn_sac=hsn
        )
        cls.p1 = make("G1 Notebook A", "4820", "18.00")
        cls.p2 = make("G1 Notebook B", "4820", "18.00")
        cls.p3 = make("G1 Pen", "9608", "12.00")
        cls.p4 = make("G1 No-HSN Item", "", "18.00")
        cls.p5 = make("G1 Rice", "1006", "0.00")


class Gstr1ReportTests(Gstr1Fixture, APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.staff = User.objects.create_user(username="g1-staff", password="Pass-12345!", role="staff")
        cls.make_profile()
        cls.make_products()
        cls.alpha = Customer.objects.create(name="ALPHA TRADERS", gstin="27BBBBB1111B1Z1", state_code="27")
        cls.gamma = Customer.objects.create(name="GAMMA STORES", gstin="29CCCCC2222C1Z2", state_code="29")
        cls.delta = Customer.objects.create(name="DELTA RETAIL", state_code="29")

        cls.a1 = cls.invoice("A000001", day(5), cls.alpha, "2256.00", "0.00", "27", [
            cls.local(cls.p1, 10, "1000.00", "18", "90.00", "90.00"),
            cls.local(cls.p2, 5, "500.00", "18", "45.00", "45.00"),
            cls.local(cls.p3, 4, "200.00", "12", "12.00", "12.00"),
            cls.local(cls.p1, 2, "100.00", "12", "6.00", "6.00"),
            cls.nil(cls.p5, 3, "150.00"),
        ])
        cls.a2 = cls.invoice("A000002", day(3), cls.gamma, "1500.00", "-0.70", "29", [
            cls.inter(cls.p3, 10, "1234.56", "12", "148.15"),
            cls.inter(cls.p4, 1, "99.99", "18", "18.00"),
        ])
        cls.a3 = cls.invoice("A000003", day(3), cls.alpha, "12.00", "0.08", "27", [
            cls.local(cls.p1, 1, "10.10", "18", "0.91", "0.91"),
        ])
        cls.w1 = cls.invoice("A000004", day(4), None, "295.00", "0.00", "27", [
            cls.local(cls.p1, 2, "200.00", "18", "18.00", "18.00"),
            cls.local(cls.p4, 1, "50.00", "18", "4.50", "4.50"),
        ])
        cls.w2 = cls.invoice("A000005", day(2), None, "152.00", "0.00", "27", [
            cls.local(cls.p3, 1, "100.00", "12", "6.00", "6.00"),
            cls.nil(cls.p5, 1, "40.00"),
        ])
        cls.d1 = cls.invoice("A000006", day(1), cls.delta, "177000.00", "0.00", "29", [
            cls.inter(cls.p1, 1000, "150000.00", "18", "27000.00"),
        ])
        cls.d2 = cls.invoice("A000007", day(1), cls.delta, "336.00", "0.00", "29", [
            cls.inter(cls.p3, 2, "300.00", "12", "36.00"),
        ])
        # Excluded: cancelled, draft, and posted outside the period.
        cls.invoice("A000008", day(2), cls.alpha, "1180.00", "0.00", "27",
                    [cls.local(cls.p1, 10, "1000.00", "18", "90.00", "90.00")], state=Invoice.STATE_CANCELLED)
        cls.invoice(None, day(2), cls.alpha, "1180.00", "0.00", "27",
                    [cls.local(cls.p1, 10, "1000.00", "18", "90.00", "90.00")], state=Invoice.STATE_DRAFT)
        cls.invoice("A000000", day(40), cls.alpha, "1180.00", "0.00", "27",
                    [cls.local(cls.p1, 10, "1000.00", "18", "90.00", "90.00")])

        a1_p1 = cls.a1.line_items.get(product=cls.p1, tax_rate=D("18"))
        cls.credit_note("CN-T-1", cls.a1, [(a1_p1, "2", "236.00", "36.00", "18.00", "18.00", "0.00")])
        w1_p4 = cls.w1.line_items.get(product=cls.p4)
        cls.credit_note("CN-T-2", cls.w1, [(w1_p4, "1", "59.00", "9.00", "4.50", "4.50", "0.00")])

    # -- fixture builders ---------------------------------------------------

    @staticmethod
    def local(product, qty, taxable, rate, cgst, sgst):
        half = D(rate) / 2
        return dict(product=product, qty=qty, taxable=taxable, rate=rate, cgst_rate=half, sgst_rate=half,
                    igst_rate="0", cgst=cgst, sgst=sgst, igst="0.00")

    @staticmethod
    def inter(product, qty, taxable, rate, igst):
        return dict(product=product, qty=qty, taxable=taxable, rate=rate, cgst_rate="0", sgst_rate="0",
                    igst_rate=rate, cgst="0.00", sgst="0.00", igst=igst)

    @staticmethod
    def nil(product, qty, taxable):
        return dict(product=product, qty=qty, taxable=taxable, rate="0", cgst_rate="0", sgst_rate="0",
                    igst_rate="0", cgst="0.00", sgst="0.00", igst="0.00")

    @classmethod
    def invoice(cls, number, date, customer, total, round_off, pos, lines, state=Invoice.STATE_POSTED):
        # Every field is set on create: posted invoices are immutable afterwards.
        inv = Invoice.objects.create(
            invoice_number=number,
            invoice_date=date,
            customer=customer,
            state=state,
            total_amount=D(total),
            round_off=D(round_off),
            place_of_supply=pos,
            customer_name_snapshot=customer.name if customer else "Walk-in customer",
            customer_gstin_snapshot=(customer.gstin or "") if customer else "",
            seller_business_name_snapshot=cls.seller.business_name,
            seller_gstin_snapshot=cls.seller.gstin,
            seller_state_code_snapshot="27",
        )
        for line in lines:
            tax = D(line["cgst"]) + D(line["sgst"]) + D(line["igst"])
            InvoiceLineItem.objects.create(
                invoice=inv,
                product=line["product"],
                quantity=D(line["qty"]),
                base_quantity=D(line["qty"]),
                base_unit_snapshot="piece",
                tax_rate=D(line["rate"]),
                cgst_rate=D(line["cgst_rate"]),
                sgst_rate=D(line["sgst_rate"]),
                igst_rate=D(line["igst_rate"]),
                cgst_amount=D(line["cgst"]),
                sgst_amount=D(line["sgst"]),
                igst_amount=D(line["igst"]),
                tax_amount=tax,
                taxable_value_snapshot=D(line["taxable"]),
                line_total=D(line["taxable"]) + tax,
                product_name_snapshot=line["product"].name,
                hsn_sac_snapshot=line["product"].hsn_sac,
            )
        return inv

    @classmethod
    def credit_note(cls, number, invoice, lines):
        note = CreditNote.objects.create(
            credit_note_number=number,
            original_invoice=invoice,
            total_amount=sum((D(line[2]) for line in lines), D("0.00")),
        )
        for original, qty, line_total, tax, cgst, sgst, igst in lines:
            CreditNoteLineItem.objects.create(
                credit_note=note, invoice_line_item=original, product=original.product, quantity=D(qty),
                tax_rate=original.tax_rate, cgst_rate=original.cgst_rate, sgst_rate=original.sgst_rate,
                igst_rate=original.igst_rate, tax_amount=D(tax), cgst_amount=D(cgst), sgst_amount=D(sgst),
                igst_amount=D(igst), line_total=D(line_total),
            )
        return note

    def report(self):
        return build_gstr1_report(*PERIOD)

    @staticmethod
    def pick(totals, *keys):
        return {key: totals[key] for key in keys}

    # -- the per-(HSN, rate) split -----------------------------------------

    def test_b2b_blocks_split_per_hsn_and_rate(self):
        rows = self.report()["b2b"]["rows"]
        self.assertEqual(
            [(row["invoice_no"], row["hsn"], row["tax_rate"]) for row in rows],
            [
                ("A000001", "4820", D("12")), ("", "4820", D("18")), ("", "9608", D("12")),
                ("A000002", "9608", D("12")), ("", "", D("18")),
                ("A000003", "4820", D("18")),
            ],
        )
        a1_4820_18 = rows[1]
        self.assertEqual(
            self.pick(a1_4820_18, "quantity", "amount", "taxable", "sgst", "cgst", "igst", "total_gst"),
            {"quantity": D("15"), "amount": D("1770.00"), "taxable": D("1500.00"), "sgst": D("135.00"),
             "cgst": D("135.00"), "igst": D("0.00"), "total_gst": D("270.00")},
        )
        self.assertEqual((a1_4820_18["sgst_rate"], a1_4820_18["cgst_rate"], a1_4820_18["igst_rate"]), (D("9"), D("9"), D("0")))
        a2_9608 = rows[3]
        self.assertEqual((a2_9608["igst_rate"], a2_9608["igst"], a2_9608["taxable"]), (D("12"), D("148.15"), D("1234.56")))

    def test_first_row_carries_invoice_fields_later_rows_do_not(self):
        rows = self.report()["b2b"]["rows"]
        first, second = rows[0], rows[1]
        self.assertTrue(first["first_row"])
        self.assertEqual(
            (first["s_no"], first["desc"], first["gstin"], first["invoice_date"], first["invoice_value"],
             first["supply_type"], first["invoice_type"]),
            (1, "ALPHA TRADERS", "27BBBBB1111B1Z1", day(5), D("2256.00"), "Local", "Regular B2B"),
        )
        self.assertFalse(second["first_row"])
        self.assertEqual(
            (second["s_no"], second["desc"], second["gstin"], second["invoice_date"], second["invoice_no"],
             second["invoice_value"], second["supply_type"]),
            (None, "", "", None, "", None, ""),
        )
        a2 = rows[3]
        self.assertEqual((a2["supply_type"], a2["invoice_value"], a2["s_no"]), ("Central", D("1500.00"), 2))

    def test_b2b_ordered_by_date_then_invoice_number(self):
        firsts = [row["invoice_no"] for row in self.report()["b2b"]["rows"] if row["first_row"]]
        self.assertEqual(firsts, ["A000001", "A000002", "A000003"])

    # -- B2B subtotal and Gross Total tie to the invoices -------------------

    def test_b2b_subtotal_ties_to_invoice_wise_totals(self):
        report = self.report()
        b2b = report["b2b"]["total"]
        self.assertEqual(
            self.pick(b2b, "invoice_value", "invoice_count", "quantity", "taxable", "sgst", "cgst", "igst", "total_gst"),
            {"invoice_value": D("3768.00"), "invoice_count": 3, "quantity": D("33"), "taxable": D("3144.65"),
             "sgst": D("153.91"), "cgst": D("153.91"), "igst": D("166.15"), "total_gst": D("473.97")},
        )
        # Invoice-wise: the same B2B invoices summed straight from their lines (nil lines excluded).
        lines = InvoiceLineItem.objects.filter(invoice__in=[self.a1, self.a2, self.a3]).exclude(tax_rate=0)
        self.assertEqual(b2b["taxable"], sum(line.taxable_value_snapshot for line in lines))
        self.assertEqual(b2b["total_gst"], sum(line.tax_amount for line in lines))
        self.assertEqual(b2b["invoice_value"], self.a1.total_amount + self.a2.total_amount + self.a3.total_amount)

    def test_gross_total_ties_to_posted_line_snapshots(self):
        gross = self.report()["gross_total"]
        self.assertEqual(
            self.pick(gross, "invoice_value", "invoice_count", "round_off", "quantity", "amount", "taxable",
                      "sgst", "cgst", "igst", "total_gst"),
            {"invoice_value": D("181551.00"), "invoice_count": 7, "round_off": D("-0.62"), "quantity": D("1043"),
             "amount": D("181551.62"), "taxable": D("153984.65"), "sgst": D("182.41"), "cgst": D("182.41"),
             "igst": D("27202.15"), "total_gst": D("27566.97")},
        )
        self.assertEqual(gross["invoice_value"], gross["taxable"] + gross["total_gst"] + gross["round_off"])

    def test_split_rows_equal_invoice_wise_totals_for_every_invoice(self):
        report = self.report()
        blocks = {}
        current = None
        for row in report["b2b"]["rows"] + report["b2cl"]["rows"]:
            if row["first_row"]:
                current = row["invoice_no"]
            blocks.setdefault(current, []).append(row)
        for number, rows in blocks.items():
            with self.subTest(invoice=number):
                lines = InvoiceLineItem.objects.filter(invoice__invoice_number=number).exclude(tax_rate=0)
                for key, field in (("taxable", "taxable_value_snapshot"), ("sgst", "sgst_amount"),
                                   ("cgst", "cgst_amount"), ("igst", "igst_amount"), ("amount", "line_total"),
                                   ("quantity", "base_quantity")):
                    self.assertEqual(sum(row[key] for row in rows), sum(getattr(line, field) for line in lines))
        self.assertEqual(report["reconciliation"]["split_mismatch_invoices"], [])

    def test_reconciliation_checks_all_tie(self):
        recon = self.report()["reconciliation"]
        failed = [check for check in recon["checks"] if not check["ok"]]
        self.assertEqual(failed, [])
        self.assertTrue(recon["ok"])
        self.assertEqual(recon["posted_line_count"], 14)

    # -- B2C -----------------------------------------------------------------

    def test_b2c_large_listed_invoice_wise(self):
        b2cl = self.report()["b2cl"]
        self.assertEqual(B2CL_INVOICE_VALUE_THRESHOLD, D("100000.00"))
        self.assertEqual([(row["invoice_no"], row["invoice_type"], row["supply_type"]) for row in b2cl["rows"]],
                         [("A000006", "B2C Large", "Central")])
        self.assertEqual(self.pick(b2cl["total"], "invoice_value", "taxable", "igst"),
                         {"invoice_value": D("177000.00"), "taxable": D("150000.00"), "igst": D("27000.00")})

    def test_b2c_small_consolidated_by_supply_pos_and_rate(self):
        b2cs = self.report()["b2cs"]
        got = [(row["supply_type"], row["place_of_supply"], row["tax_rate"], row["quantity"], row["taxable"],
                row["cgst"], row["sgst"], row["igst"]) for row in b2cs["rows"]]
        self.assertEqual(got, [
            ("Local", "27", D("12"), D("1"), D("100.00"), D("6.00"), D("6.00"), D("0.00")),
            ("Local", "27", D("18"), D("3"), D("250.00"), D("22.50"), D("22.50"), D("0.00")),
            ("Central", "29", D("12"), D("2"), D("300.00"), D("0.00"), D("0.00"), D("36.00")),
        ])
        # No customer is listed individually.
        self.assertTrue(all(row["gstin"] == "" and row["invoice_no"] == "" for row in b2cs["rows"]))
        self.assertEqual((b2cs["total"]["invoice_value"], b2cs["total"]["invoice_count"]), (D("783.00"), 3))

    def test_nil_rated_lines_reported_in_their_own_row(self):
        report = self.report()
        self.assertEqual(self.pick(report["nil_rated"]["total"], "quantity", "taxable", "total_gst"),
                         {"quantity": D("4"), "taxable": D("190.00"), "total_gst": D("0.00")})
        breakdown = {(part["registered"], part["supply_type"]): part["taxable"] for part in report["nil_rated"]["breakdown"]}
        self.assertEqual(breakdown[(True, "Local")], D("150.00"))
        self.assertEqual(breakdown[(False, "Local")], D("40.00"))
        all_rows = report["b2b"]["rows"] + report["b2cl"]["rows"] + report["b2cs"]["rows"]
        self.assertFalse(any(row["tax_rate"] == 0 for row in all_rows))

    def test_footer_rows_are_zero(self):
        report = self.report()
        for key in ("export_invoices", "advance_liability", "advance_setoff"):
            self.assertTrue(all(value == 0 for value in report[key].values()), key)

    # -- HSN summary ---------------------------------------------------------

    def test_hsn_summary_consolidates_across_invoices_and_products(self):
        summary = self.report()["hsn_summary"]
        b2b = [(e["hsn"], e["uqc"], e["rate"], e["quantity"], e["taxable"], e["igst"], e["cgst"], e["sgst"]) for e in summary["b2b"]]
        self.assertEqual(b2b, [
            ("1006", "PCS-PIECES", D("0"), D("3"), D("150.00"), D("0.00"), D("0.00"), D("0.00")),
            ("4820", "PCS-PIECES", D("12"), D("2"), D("100.00"), D("0.00"), D("6.00"), D("6.00")),
            ("4820", "PCS-PIECES", D("18"), D("16"), D("1510.10"), D("0.00"), D("135.91"), D("135.91")),
            ("9608", "PCS-PIECES", D("12"), D("14"), D("1434.56"), D("148.15"), D("12.00"), D("12.00")),
            ("", "PCS-PIECES", D("18"), D("1"), D("99.99"), D("18.00"), D("0.00"), D("0.00")),
        ])
        self.assertEqual(summary["b2b"][2]["description"], "G1 Notebook A, G1 Notebook B")
        self.assertEqual(summary["b2b"][2]["amount"], D("1781.92"))
        b2c = [(e["hsn"], e["rate"], e["quantity"], e["taxable"], e["igst"]) for e in summary["b2c"]]
        self.assertEqual(b2c, [
            ("1006", D("0"), D("1"), D("40.00"), D("0.00")),
            ("4820", D("18"), D("1002"), D("150200.00"), D("27000.00")),
            ("9608", D("12"), D("3"), D("400.00"), D("36.00")),
            ("", D("18"), D("1"), D("50.00"), D("0.00")),
        ])
        # B2B + B2C consolidated: one row per (HSN, UQC, rate).
        combined = [(e["hsn"], e["rate"], e["quantity"], e["taxable"]) for e in summary["all"]]
        self.assertEqual(combined, [
            ("1006", D("0"), D("4"), D("190.00")),
            ("4820", D("12"), D("2"), D("100.00")),
            ("4820", D("18"), D("1018"), D("151710.10")),
            ("9608", D("12"), D("17"), D("1834.56")),
            ("", D("18"), D("2"), D("149.99")),
        ])
        gross = self.report()["gross_total"]
        for key in ("quantity", "amount", "taxable", "igst", "cgst", "sgst"):
            self.assertEqual(summary["total"][key], gross[key], key)
            self.assertEqual(summary["b2b_total"][key] + summary["b2c_total"][key], gross[key], key)

    # -- blank HSN -----------------------------------------------------------

    def test_blank_hsn_lines_flagged_not_dropped(self):
        report = self.report()
        blank = report["blank_hsn"]
        self.assertEqual(blank["line_count"], 2)
        self.assertEqual(
            [(p["product_id"], p["name"], p["current_hsn"], p["line_count"], p["taxable"], p["invoices"]) for p in blank["products"]],
            [(self.p4.pk, "G1 No-HSN Item", "", 2, D("149.99"), ["A000002", "A000004"])],
        )
        # Kept in the rows and totals: A2's blank row is in the B2B block, flagged.
        blank_rows = [row for row in report["b2b"]["rows"] if row["hsn_blank"]]
        self.assertEqual([(row["taxable"], row["igst"]) for row in blank_rows], [(D("99.99"), D("18.00"))])
        self.assertTrue(report["reconciliation"]["ok"])
        self.assertEqual(report["status"], "attention")
        self.assertIn("2 invoice line(s) in 1 product(s) have no HSN code", report["flags"][0])

    # -- credit notes --------------------------------------------------------

    def test_credit_notes_included_as_negative_adjustments(self):
        report = self.report()
        credit = report["credit_notes"]
        self.assertTrue(credit["included"])
        self.assertEqual(
            [(row["invoice_no"], row["invoice_type"], row["hsn"], row["tax_rate"], row["taxable"], row["cgst"], row["sgst"])
             for row in credit["rows"]],
            [("CN-T-1", "Credit Note (CDNR)", "4820", D("18"), D("-200.00"), D("-18.00"), D("-18.00")),
             ("CN-T-2", "Credit Note (Unregistered)", "", D("18"), D("-50.00"), D("-4.50"), D("-4.50"))],
        )
        self.assertEqual(credit["rows"][0]["original_invoice_no"], "A000001")
        self.assertEqual((credit["cdnr_total"]["taxable"], credit["cdnur_total"]["taxable"]), (D("-200.00"), D("-50.00")))
        self.assertEqual((credit["total"]["invoice_value"], credit["total"]["note_count"]), (D("-295.00"), 2))
        net = report["net_total"]
        self.assertEqual((net["taxable"], net["total_gst"], net["invoice_value"]),
                         (D("153734.65"), D("27521.97"), D("181256.00")))
        # The Gross Total stays sales-only.
        self.assertEqual(report["gross_total"]["taxable"], D("153984.65"))
        net_4820 = [e for e in report["hsn_summary_net"]["b2b"] if e["hsn"] == "4820" and e["rate"] == 18][0]
        self.assertEqual((net_4820["quantity"], net_4820["taxable"]), (D("14"), D("1310.10")))
        self.assertEqual(credit["taxable_flags"], [])
        self.assertEqual(credit["blank_hsn_lines"], 1)
        self.assertTrue(any("Credit notes: INCLUDED" in note for note in report["notes"]))

    def test_credit_note_with_inconsistent_taxable_is_flagged(self):
        # Seen with notes against tax-inclusive invoices: the stored note line
        # (line_total - tax_amount) is larger than its share of the original
        # line's taxable value. The report shows the stored figure and flags it.
        a3_line = self.a3.line_items.get()
        self.credit_note("CN-T-3", self.a3, [(a3_line, "1", "12.82", "1.82", "0.91", "0.91", "0.00")])
        report = self.report()
        self.assertEqual(
            report["credit_notes"]["taxable_flags"],
            [{"credit_note_number": "CN-T-3", "invoice_no": "A000003", "stored_taxable": D("11.00"),
              "original_line_share": D("10.10")}],
        )
        self.assertTrue(any("credit-note line(s) have a stored taxable value" in flag for flag in report["flags"]))
        self.assertEqual(report["credit_notes"]["rows"][-1]["taxable"], D("-11.00"))  # stored value, not recomputed
        self.assertTrue(report["reconciliation"]["ok"])

    # -- failure is loud -----------------------------------------------------

    def test_line_that_does_not_add_up_fails_reconciliation(self):
        bad_day = day(9)
        inv = self.invoice("A000099", bad_day, self.alpha, "117.00", "0.00", "27", [])
        InvoiceLineItem.objects.create(  # CGST + SGST = 18.00 but tax_amount says 17.00
            invoice=inv, product=self.p1, quantity=D("1"), base_quantity=D("1"), tax_rate=D("18"),
            cgst_rate=D("9"), sgst_rate=D("9"), cgst_amount=D("9.00"), sgst_amount=D("9.00"),
            tax_amount=D("17.00"), taxable_value_snapshot=D("100.00"), line_total=D("117.00"), hsn_sac_snapshot="4820",
        )
        report = build_gstr1_report(bad_day, bad_day)
        self.assertFalse(report["reconciliation"]["ok"])
        self.assertEqual(report["reconciliation"]["line_mismatch_invoices"], ["A000099"])
        self.assertEqual(report["status"], "attention")
        self.assertTrue(report["flags"][0].startswith("RECONCILIATION FAILED"))

    # -- JSON API and export -------------------------------------------------

    def test_json_endpoint(self):
        self.client.force_authenticate(self.staff)
        response = self.client.get("/api/reports/gstr1-hsn/", {"from": PERIOD[0].isoformat(), "to": PERIOD[1].isoformat()})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        data = response.json()
        self.assertEqual(data["columns"], COLUMNS)
        self.assertEqual(data["gross_total"]["taxable"], "153984.65")
        self.assertEqual(data["credit_notes"]["total"]["taxable"], "-250.00")
        self.assertEqual(data["b2b"]["rows"][0]["invoice_date"], day(5).isoformat())
        self.assertEqual(data["title"], f"GSTR1 DETAILS FOR THE PERIOD {PERIOD[0]:%d/%m/%Y} TO {PERIOD[1]:%d/%m/%Y}")
        self.assertTrue(data["reconciliation"]["ok"])

    def test_dates_required_and_auth(self):
        response = self.client.get("/api/reports/gstr1-hsn/", {"from": "2026-11-01", "to": "2026-11-30"})
        self.assertIn(response.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.client.force_authenticate(self.staff)
        for params in ({}, {"from": "2026-11-01"}, {"from": "2026-11-30", "to": "2026-11-01"}, {"from": "x", "to": "y"}):
            with self.subTest(params=params):
                self.assertEqual(self.client.get("/api/reports/gstr1-hsn/", params).status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(self.client.get("/api/reports/gstr1-hsn/export/", params).status_code, status.HTTP_400_BAD_REQUEST)

    def test_export_marg_layout(self):
        self.client.force_authenticate(self.staff)
        response = self.client.get("/api/reports/gstr1-hsn/export/", {"from": PERIOD[0].isoformat(), "to": PERIOD[1].isoformat()})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertIn(f'filename="gstr1-hsn-{PERIOD[0]:%Y%m%d}-{PERIOD[1]:%Y%m%d}.xlsx"', response["Content-Disposition"])
        workbook = openpyxl.load_workbook(io.BytesIO(response.content))
        self.assertEqual(workbook.sheetnames, ["GSTR1 Detail", "HSN Summary", "Checks"])
        ws = workbook["GSTR1 Detail"]
        self.assertEqual(ws["A1"].value, "GSTR1 TEST TRADERS")
        self.assertEqual(ws["A2"].value, "Shop 1, Main Road, Mumbai 400001")
        self.assertEqual(ws["A3"].value, "GSTIN : 27AAAAA0000A1Z5")
        self.assertEqual(ws["A4"].value, f"GSTR1 DETAILS FOR THE PERIOD {PERIOD[0]:%d/%m/%Y} TO {PERIOD[1]:%d/%m/%Y}")
        rows = list(ws.iter_rows(values_only=True))
        header_index = next(i for i, row in enumerate(rows) if row[0] == "S.No")
        self.assertEqual(list(rows[header_index]), COLUMNS)
        by_label = {row[1]: row for row in rows if row[1]}
        gross = next(row for label, row in by_label.items() if str(label).startswith("Gross Total"))
        col = {name: i for i, name in enumerate(COLUMNS)}
        self.assertEqual(gross[col["Taxable Amount"]], 153984.65)
        self.assertEqual(gross[col["Invoice Value"]], 181551.0)
        self.assertEqual(gross[col["IGST Amt"]], 27202.15)
        for label in ("Nil Rated/Exempted", "Export Invoices", "Tax Liability on Advance", "Set-off Tax on Advance"):
            self.assertIn(label, by_label)
        b2b_total = next(row for label, row in by_label.items() if str(label).startswith("B2B Total"))
        self.assertEqual(b2b_total[col["Taxable Amount"]], 3144.65)
        self.assertTrue(any(row[col["HSN Code"]] == "BLANK HSN" for row in rows))
        self.assertTrue(any("CREDIT NOTES ISSUED IN THE PERIOD" in str(row[0]) for row in rows))
        self.assertTrue(any("above Rs 1,00,000" in str(row[0]) for row in rows))
        self.assertTrue(any(str(row[0]).startswith("ATTENTION: 2 invoice line(s)") for row in rows))
        # The detail sheet's B2B + B2CL + B2CS + nil rows add up to the Gross Total.
        hsn_rows = list(workbook["HSN Summary"].iter_rows(values_only=True))
        all_total = hsn_rows[next(i for i, r in enumerate(hsn_rows) if r[0] and "ALL SALES" in str(r[0])) + 1:]
        total_row = next(r for r in all_total if r[0] == "Total")
        self.assertEqual(total_row[6], 153984.65)
        checks = list(workbook["Checks"].iter_rows(values_only=True))
        self.assertFalse(any(r[3] == "DOES NOT TIE" for r in checks))
        self.assertTrue(any(r[0] == self.p4.pk and r[1] == "G1 No-HSN Item" for r in checks))

    def test_export_of_empty_period(self):
        report = build_gstr1_report(datetime.date(2020, 1, 1), datetime.date(2020, 1, 31))
        self.assertTrue(report["reconciliation"]["ok"])
        self.assertEqual(report["gross_total"]["taxable"], D("0.00"))
        workbook = openpyxl.load_workbook(io.BytesIO(build_gstr1_xlsx(report)))
        self.assertEqual(workbook["GSTR1 Detail"]["A4"].value, "GSTR1 DETAILS FOR THE PERIOD 01/01/2020 TO 31/01/2020")

    def test_serializer_never_emits_negative_zero(self):
        self.assertEqual(serialize_gstr1_report({"a": -D("0.00"), "b": D("-1.50")}), {"a": "0.00", "b": "-1.50"})


class Gstr1ServiceEndToEndTests(Gstr1Fixture, APITestCase):
    """Invoices and a credit note made through the real posting services."""

    @classmethod
    def setUpTestData(cls):
        cls.staff = User.objects.create_user(username="g1e-staff", password="Pass-12345!", role="staff")
        cls.admin = User.objects.create_user(username="g1e-admin", password="Pass-12345!", role="admin")
        cls.make_profile()
        cls.make_products()
        supplier = Supplier.objects.create(name="G1 Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27")
        create_purchase(
            supplier=supplier, warehouse=get_default_warehouse(), invoice_date=TODAY,
            line_items=[{"product": p, "quantity": D("500"), "rate": D("10.00")} for p in (cls.p1, cls.p2, cls.p3, cls.p4, cls.p5)],
            created_by=cls.admin, post=True,
        )
        cls.local_b2b = Customer.objects.create(name="E2E LOCAL", gstin="27DDDDD3333D1Z3", state_code="27",
                                                gst_registration_type="registered")
        cls.inter_b2b = Customer.objects.create(name="E2E INTER", gstin="29EEEEE4444E1Z4", state_code="29",
                                                gst_registration_type="registered")

    def line(self, product, qty, rate, tax):
        return {"product": product, "quantity": D(qty), "rate_charged": D(rate), "tax_rate": D(tax)}

    def test_posted_invoices_and_credit_note_tie_out(self):
        inv1 = create_invoice(customer=self.local_b2b, created_by=self.staff, payment_type="credit", line_items=[
            self.line(self.p1, "3", "33.33", "18"), self.line(self.p2, "7", "12.37", "18"),
            self.line(self.p3, "2", "9.99", "12"), self.line(self.p5, "4", "25.00", "0"),
        ])
        inv2 = create_invoice(customer=self.inter_b2b, created_by=self.staff, payment_type="credit", line_items=[
            self.line(self.p3, "5", "11.11", "12"), self.line(self.p4, "1", "7.77", "18"),
        ])
        inv3 = create_invoice(customer=None, created_by=self.staff, payment_type="cash", line_items=[
            self.line(self.p1, "1", "45.45", "18"), self.line(self.p3, "1", "19.19", "12"),
        ])
        inv4 = create_invoice(customer=self.local_b2b, created_by=self.staff, payment_type="credit",
                              tax_mode=Invoice.TAX_MODE_INCLUSIVE, line_items=[self.line(self.p1, "2", "118.00", "18")])
        line = inv1.line_items.get(product=self.p1)
        create_credit_note(original_invoice=inv1, created_by=self.staff, line_items=[
            {"invoice_line_item": line, "product": self.p1, "quantity": D("1")},
        ])

        report = build_gstr1_report(TODAY, TODAY)
        failed = [check for check in report["reconciliation"]["checks"] if not check["ok"]]
        self.assertEqual(failed, [])

        invoices = [inv1, inv2, inv3, inv4]
        lines = InvoiceLineItem.objects.filter(invoice__in=invoices)
        gross = report["gross_total"]
        self.assertEqual(gross["taxable"], sum(l.taxable_value_snapshot for l in lines))
        self.assertEqual(gross["cgst"], sum(l.cgst_amount for l in lines))
        self.assertEqual(gross["sgst"], sum(l.sgst_amount for l in lines))
        self.assertEqual(gross["igst"], sum(l.igst_amount for l in lines))
        for inv in invoices:
            inv.refresh_from_db()
        self.assertEqual(gross["invoice_value"], sum(inv.total_amount for inv in invoices))
        self.assertEqual(gross["invoice_value"], gross["amount"] + sum(inv.round_off for inv in invoices))

        firsts = [row for row in report["b2b"]["rows"] if row["first_row"]]
        self.assertEqual([row["supply_type"] for row in firsts], ["Local", "Central", "Local"])
        self.assertEqual(report["b2cs"]["total"]["invoice_count"], 1)
        self.assertEqual(report["nil_rated"]["total"]["taxable"], D("100.00"))
        self.assertEqual(len(report["credit_notes"]["rows"]), 1)
        self.assertEqual(report["credit_notes"]["rows"][0]["taxable"], D("-33.33"))
        self.assertEqual(report["credit_notes"]["taxable_flags"], [])
