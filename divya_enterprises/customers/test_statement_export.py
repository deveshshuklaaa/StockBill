"""Customer statement of account: Excel export and reconciliation to dues."""

from datetime import date
from decimal import Decimal
from io import BytesIO

from openpyxl import load_workbook
from rest_framework.test import APIClient, APITestCase

from accounts.models import User
from billing.models import BusinessProfile, Invoice, Payment, PaymentReversal

from .models import Customer


class CustomerStatementExportTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(username="stmt-admin", password="StrongPass123!", role="admin")
        cls.staff = User.objects.create_user(username="stmt-staff", password="StrongPass123!", role="staff")
        BusinessProfile.objects.create(
            business_name="Divya Test Enterprises", gstin="27DIVYA1234A1Z5",
            registered_address="Shop 1, Main Road", state="Maharashtra", state_code="27",
        )
        cls.customer = Customer.objects.create(
            name="J K Traders", contact_info="9820011122", gstin="27JKTRADERS1A1Z5",
            billing_address="12 Market Lane", state="Maharashtra", state_code="27",
            opening_balance=Decimal("100.00"),
        )

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        inv1 = self.invoice("INV-S-1", "500.00", date(2026, 10, 20))
        pay = Payment.objects.create(customer=self.customer, invoice=inv1, amount=Decimal("200.00"), payment_date=date(2026, 10, 25))
        PaymentReversal.objects.create(payment=pay, amount=Decimal("50.00"), reason="Bank correction", reversed_by=self.admin)
        self.invoice("INV-S-2", "300.00", date(2026, 11, 10))
        Payment.objects.create(customer=self.customer, amount=Decimal("80.00"), payment_date=date(2026, 11, 15))

    def invoice(self, number, amount, when):
        return Invoice.objects.create(
            invoice_number=number, customer=self.customer, payment_type="credit",
            total_amount=Decimal(amount), state=Invoice.STATE_POSTED, invoice_date=when, created_by=self.admin,
        )

    def sheet(self, params=None):
        response = self.client.get(f"/api/customers/{self.customer.pk}/statement/export/", params or {})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertIn('attachment; filename="customer-statement-j-k-traders-', response["Content-Disposition"])
        return [list(row) for row in load_workbook(BytesIO(response.content)).active.iter_rows(values_only=True)]

    def test_full_statement_header_rows_and_closing_reconciles_to_outstanding(self):
        rows = self.sheet()
        flat = [str(v) for row in rows for v in row if v is not None]
        self.assertEqual(rows[0][0], "Divya Test Enterprises")
        self.assertIn("CUSTOMER STATEMENT OF ACCOUNT", flat)
        self.assertIn("J K Traders", flat)
        self.assertIn("27JKTRADERS1A1Z5", flat)
        types = [row[1] for row in rows if row[1] in {"Opening balance", "Invoice", "Payment", "Payment reversal"}]
        self.assertEqual(types.count("Invoice"), 2)
        self.assertEqual(types.count("Payment"), 2)
        self.assertEqual(types.count("Payment reversal"), 1)
        closing = [row for row in rows if row[1] == "CLOSING"][0]
        # opening 100 + 500 - 200 + 50 + 300 - 80
        outstanding = Customer.objects.get(pk=self.customer.pk).outstanding_balance
        self.assertEqual(outstanding, Decimal("670.00"))
        self.assertEqual(Decimal(str(closing[5])), outstanding)
        self.assertEqual(closing[6], "670.00 Due")
        # Totals: debits = opening 100 + invoices 800 + reversal 50; credits = payments 280.
        self.assertEqual(Decimal(str(closing[3])), Decimal("950"))
        self.assertEqual(Decimal(str(closing[4])), Decimal("280"))
        self.assertFalse(any(row[1] == "CURRENT OUTSTANDING" for row in rows))

    def test_dated_statement_brings_balance_forward_and_shows_current_outstanding(self):
        rows = self.sheet({"from": "2026-11-01", "to": "2026-11-12"})
        brought = [row for row in rows if row[1] == "Brought forward"][0]
        # 100 + 500 - 200; the reversal is dated today, so it falls after this range
        self.assertEqual(Decimal(str(brought[5])), Decimal("400"))
        closing = [row for row in rows if row[1] == "CLOSING"][0]
        self.assertEqual(Decimal(str(closing[5])), Decimal("700"))
        current = [row for row in rows if row[1] == "CURRENT OUTSTANDING"][0]
        self.assertEqual(Decimal(str(current[5])), Customer.objects.get(pk=self.customer.pk).outstanding_balance)

    def test_report_includes_business_header_for_the_printed_statement(self):
        data = self.client.get(f"/api/customers/{self.customer.pk}/report/").data
        self.assertEqual(data["business"]["business_name"], "Divya Test Enterprises")
        self.assertEqual(data["statement_closing_balance"], data["outstanding_balance"])

    def test_staff_can_export_anonymous_cannot_and_bad_dates_are_rejected(self):
        staff = APIClient()
        staff.force_authenticate(self.staff)
        self.assertEqual(staff.get(f"/api/customers/{self.customer.pk}/statement/export/").status_code, 200)
        self.assertIn(APIClient().get(f"/api/customers/{self.customer.pk}/statement/export/").status_code, {401, 403})
        bad = self.client.get(f"/api/customers/{self.customer.pk}/statement/export/", {"from": "01-11-2026"})
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(self.client.get("/api/customers/999999/statement/export/").status_code, 404)
