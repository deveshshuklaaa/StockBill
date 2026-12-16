"""Contract tests for GET /api/analytics/receivables-aging/ (see analytics/API.md).

Every sale is 1 x 100.00 + 18% GST = 118.00 per unit, so an invoice of N units
totals 118.00 * N. Invoice dates are set by patching ``timezone.now`` while the
invoice is created (``invoice_date`` is immutable afterwards).
"""

import datetime
import re
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, DebitNote, Invoice
from billing.services import (
    cancel_invoice,
    create_credit_note,
    create_invoice,
    create_payment,
    reverse_payment,
)
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

URL = "/api/analytics/receivables-aging/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
UNIT = Decimal("118.00")


def D(value):
    return Decimal(str(value))


def money(n):
    return f"{Decimal(n):.2f}"


class ReceivablesBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="ar-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="ar-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="AR Business",
            gstin="27ARBUS1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax, _ = TaxRate.objects.get_or_create(
            name="GST 18%", defaults={"rate": Decimal("18.00")}
        )
        cls.warehouse = get_default_warehouse()
        cls.supplier = Supplier.objects.create(
            name="AR Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.product = Product.objects.create(
            name="AR Product",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("100.00"),
            cost_price=Decimal("0"),
            tax=cls.tax,
            current_stock=0,
        )
        create_purchase(
            supplier=cls.supplier,
            warehouse=cls.warehouse,
            invoice_date=datetime.date(2025, 1, 1),
            line_items=[{"product": cls.product, "quantity": Decimal("5000"), "rate": Decimal("60.00")}],
            created_by=cls.admin,
            post=True,
        )

    def setUp(self):
        self.client.force_authenticate(self.admin)
        self.today = timezone.localdate()
        self._n = 0

    # ---- fixtures -------------------------------------------------------
    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def ago(self, days):
        return self.today - datetime.timedelta(days=days)

    def cust(self, name=None, *, opening="0", credit_limit="0", credit_days=0):
        self._n += 1
        return Customer.objects.create(
            name=name or f"AR Customer {self._n}",
            state_code="27",
            opening_balance=Decimal(opening),
            credit_limit=Decimal(credit_limit),
            credit_days=credit_days,
        )

    def inv(self, customer, days_ago=0, qty=1, payment_type="credit", state=Invoice.STATE_POSTED):
        with self.at(self.ago(days_ago)):
            return create_invoice(
                customer=customer,
                created_by=self.admin,
                payment_type=payment_type,
                state=state,
                line_items=[
                    {
                        "product": self.product,
                        "quantity": Decimal(qty),
                        "rate_charged": Decimal("100.00"),
                        "tax_rate": Decimal("18.00"),
                    }
                ],
            )

    def pay(self, customer, amount, invoice=None):
        return create_payment(
            customer=customer, invoice=invoice, amount=Decimal(amount), actor=self.admin
        )

    def reverse(self, payment, amount):
        return reverse_payment(
            payment_id=payment.pk, amount=Decimal(amount), reversed_by=self.admin, reason="ar test"
        )

    def debit_note(self, customer, amount, days_ago=0):
        with self.at(self.ago(days_ago)):
            return DebitNote.objects.create(
                customer=customer, amount=Decimal(amount), reason="ar test", created_by=self.admin
            )

    def credit_note(self, invoice, qty):
        line = invoice.line_items.get()
        return create_credit_note(
            original_invoice=invoice,
            reason="ar test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": self.product, "quantity": Decimal(qty)}
            ],
        )

    # ---- requests -------------------------------------------------------
    def get(self, **params):
        return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()

    def row(self, body, customer):
        rows = [c for c in body["customers"] if c["id"] == customer.pk]
        return rows[0] if rows else None

    def bucket(self, body, key):
        return D(next(b["amount"] for b in body["buckets"] if b["key"] == key))


class PermissionTests(ReceivablesBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get()
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("customers", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get().status_code, 200)


class ValidationTests(ReceivablesBase):
    def test_invalid_dso_days_is_400_with_detail(self):
        for value in ("29", "366", "abc", "0", "-5", "90.5"):
            response = self.get(dso_days=value)
            self.assertEqual(response.status_code, 400, value)
            self.assertIsInstance(response.json()["detail"], str)

    def test_dso_days_bounds_accepted(self):
        for value, expected in (("30", 30), ("365", 365)):
            self.assertEqual(self.ok(dso_days=value)["dso"]["days"], expected)

    def test_default_dso_days_is_90(self):
        self.assertEqual(self.ok()["dso"]["days"], 90)


class ShapeTests(ReceivablesBase):
    def test_empty_response_shape(self):
        body = self.ok()
        self.assertEqual(body["as_of"], self.today.isoformat())
        self.assertEqual(
            [b["key"] for b in body["buckets"]], ["opening", "0-30", "31-60", "61-90", "90+"]
        )
        for b in body["buckets"]:
            self.assertRegex(b["amount"], MONEY_RE)
        self.assertEqual(body["customers"], [])
        self.assertEqual(body["total_outstanding"], "0.00")
        self.assertEqual(body["total_overdue"], "0.00")
        self.assertEqual(body["advances"], "0.00")
        self.assertIsNone(body["dso"]["value"])
        self.assertEqual(body["dso"]["credit_sales"], "0.00")
        self.assertEqual(body["check"]["difference"], "0.00")

    def test_customer_row_shape_and_money_format(self):
        c = self.cust("Shape Co", credit_limit="5000", credit_days=30)
        self.inv(c, 10)
        row = self.row(self.ok(), c)
        self.assertEqual(row["name"], "Shape Co")
        self.assertEqual(row["credit_days"], 30)
        for key in ("credit_limit", "opening", "b0_30", "b31_60", "b61_90", "b90_plus", "total"):
            self.assertRegex(row[key], MONEY_RE, key)
        self.assertEqual(row["credit_limit"], "5000.00")
        self.assertEqual(row["oldest_open_date"], self.ago(10).isoformat())
        self.assertIsInstance(row["over_limit"], bool)


class OpenItemTests(ReceivablesBase):
    def test_unpaid_credit_invoice_listed(self):
        c = self.cust()
        self.inv(c, 10)
        body = self.ok()
        row = self.row(body, c)
        self.assertEqual(row["total"], money(UNIT))
        self.assertEqual(row["b0_30"], money(UNIT))
        self.assertEqual(row["opening"], "0.00")
        self.assertEqual(body["total_outstanding"], money(UNIT))

    def test_partial_payment_linked_to_invoice_reduces_open_amount(self):
        c = self.cust()
        invoice = self.inv(c, 40)
        self.pay(c, "50.00", invoice=invoice)
        row = self.row(self.ok(), c)
        self.assertEqual(row["total"], "68.00")
        self.assertEqual(row["b31_60"], "68.00")
        self.assertEqual(row["b0_30"], "0.00")

    def test_fully_paid_invoice_customer_omitted(self):
        c = self.cust()
        invoice = self.inv(c, 40)
        self.pay(c, UNIT, invoice=invoice)
        body = self.ok()
        self.assertIsNone(self.row(body, c))
        self.assertEqual(body["total_outstanding"], "0.00")

    def test_cash_invoice_nets_to_zero_and_is_not_listed(self):
        c = self.cust()
        self.inv(c, 5, payment_type="cash")
        body = self.ok()
        self.assertIsNone(self.row(body, c))
        self.assertEqual(body["total_outstanding"], "0.00")
        self.assertEqual(body["advances"], "0.00")

    def test_draft_and_cancelled_invoices_not_counted(self):
        c = self.cust()
        self.inv(c, 5, state=Invoice.STATE_DRAFT)
        cancelled = self.inv(c, 5)
        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="ar test")
        self.assertIsNone(self.row(self.ok(), c))

    def test_opening_balance_in_its_own_column(self):
        c = self.cust(opening="500.00")
        body = self.ok()
        row = self.row(body, c)
        self.assertEqual(row["opening"], "500.00")
        self.assertEqual(row["total"], "500.00")
        for key in ("b0_30", "b31_60", "b61_90", "b90_plus"):
            self.assertEqual(row[key], "0.00", key)
        self.assertEqual(self.bucket(body, "opening"), Decimal("500.00"))
        self.assertEqual(self.bucket(body, "90+"), Decimal("0.00"))

    def test_debit_note_is_dated_by_created_at(self):
        c = self.cust()
        self.debit_note(c, "77.00", days_ago=45)
        row = self.row(self.ok(), c)
        self.assertEqual(row["b31_60"], "77.00")
        self.assertEqual(row["b0_30"], "0.00")
        self.assertEqual(row["total"], "77.00")
        self.assertEqual(row["oldest_open_date"], self.ago(45).isoformat())

    def test_credit_note_reduces_its_invoice(self):
        c = self.cust()
        invoice = self.inv(c, 40, qty=2)  # 236.00
        self.credit_note(invoice, 1)  # -118.00
        row = self.row(self.ok(), c)
        self.assertEqual(row["total"], money(UNIT))
        self.assertEqual(row["b31_60"], money(UNIT))
        # Credit note is not a separate dated item: nothing lands in 0-30.
        self.assertEqual(row["b0_30"], "0.00")

    def test_fully_credited_invoice_omits_customer(self):
        c = self.cust()
        self.credit_note(self.inv(c, 40), 1)
        self.assertIsNone(self.row(self.ok(), c))

    def test_reversal_of_linked_payment_reopens_invoice_in_invoice_bucket(self):
        c = self.cust()
        invoice = self.inv(c, 40)
        payment = self.pay(c, UNIT, invoice=invoice)
        self.assertIsNone(self.row(self.ok(), c))
        self.reverse(payment, UNIT)
        row = self.row(self.ok(), c)
        self.assertEqual(row["b31_60"], money(UNIT))
        self.assertEqual(row["b0_30"], "0.00")

    def test_reversal_of_on_account_payment_is_dated_by_created_at(self):
        c = self.cust()
        self.inv(c, 50)  # 118.00 in 31-60
        payment = self.pay(c, UNIT)  # on account, clears the invoice FIFO
        self.assertIsNone(self.row(self.ok(), c))
        self.reverse(payment, UNIT)  # debit item dated today, invoice stays cleared
        row = self.row(self.ok(), c)
        self.assertEqual(row["total"], money(UNIT))
        self.assertEqual(row["b0_30"], money(UNIT))
        self.assertEqual(row["b31_60"], "0.00")


class FifoTests(ReceivablesBase):
    def test_on_account_payment_applies_to_opening_first(self):
        c = self.cust(opening="500.00")
        self.inv(c, 10)
        self.pay(c, "200.00")
        row = self.row(self.ok(), c)
        self.assertEqual(row["opening"], "300.00")
        self.assertEqual(row["b0_30"], money(UNIT))
        self.assertEqual(row["total"], "418.00")

    def test_on_account_payment_spills_from_opening_to_invoice(self):
        c = self.cust(opening="500.00")
        self.inv(c, 10)
        self.pay(c, "550.00")
        row = self.row(self.ok(), c)
        self.assertEqual(row["opening"], "0.00")
        self.assertEqual(row["b0_30"], "68.00")
        self.assertEqual(row["total"], "68.00")

    def test_on_account_payment_applies_to_oldest_invoice_first(self):
        c = self.cust()
        self.inv(c, 40)  # older, 118
        self.inv(c, 10)  # newer, 118
        self.pay(c, "150.00")
        row = self.row(self.ok(), c)
        self.assertEqual(row["b31_60"], "0.00")
        self.assertEqual(row["b0_30"], "86.00")
        self.assertEqual(row["total"], "86.00")

    def test_on_account_payment_is_not_applied_to_newer_item_first(self):
        c = self.cust()
        self.inv(c, 100)  # 90+
        self.inv(c, 5)
        self.pay(c, "100.00")
        row = self.row(self.ok(), c)
        self.assertEqual(row["b90_plus"], "18.00")
        self.assertEqual(row["b0_30"], money(UNIT))

    def test_debit_note_participates_in_fifo_by_date(self):
        c = self.cust()
        self.debit_note(c, "100.00", days_ago=70)
        self.inv(c, 10)
        self.pay(c, "60.00")
        row = self.row(self.ok(), c)
        self.assertEqual(row["b61_90"], "40.00")
        self.assertEqual(row["b0_30"], money(UNIT))


class ClarificationTests(ReceivablesBase):
    def test_payment_linked_to_other_customers_invoice_is_on_account(self):
        owner, payer = self.cust(), self.cust()
        invoice = self.inv(owner, 10)
        # Bypass the service guard to create the inconsistent row directly.
        from billing.models import Payment

        Payment.objects.create(customer=payer, invoice=invoice, amount=Decimal("50.00"))
        body = self.ok()
        self.assertEqual(self.row(body, owner)["total"], money(UNIT))
        self.assertIsNone(self.row(body, payer))
        self.assertEqual(body["advances"], "50.00")
        self.assertEqual(body["check"]["difference"], "0.00")

    def test_negative_opening_balance_is_a_credit_item(self):
        c = self.cust(opening="-100.00")
        self.inv(c, 10)
        row = self.row(self.ok(), c)
        self.assertEqual(row["opening"], "0.00")
        self.assertEqual(row["b0_30"], "18.00")
        self.assertEqual(row["total"], "18.00")

    def test_negative_opening_alone_is_advance(self):
        c = self.cust(opening="-100.00")
        body = self.ok()
        self.assertIsNone(self.row(body, c))
        self.assertEqual(body["advances"], "100.00")
        self.assertEqual(body["check"]["difference"], "0.00")


class BucketTests(ReceivablesBase):
    def test_bucket_boundaries(self):
        c = self.cust()
        # ages -> units: 30->1, 31->2, 60->3, 61->4, 90->5, 91->6, 0->7
        for age, qty in ((30, 1), (31, 2), (60, 3), (61, 4), (90, 5), (91, 6), (0, 7)):
            self.inv(c, age, qty=qty)
        body = self.ok()
        row = self.row(body, c)
        self.assertEqual(row["b0_30"], money(UNIT * 8))
        self.assertEqual(row["b31_60"], money(UNIT * 5))
        self.assertEqual(row["b61_90"], money(UNIT * 9))
        self.assertEqual(row["b90_plus"], money(UNIT * 6))
        self.assertEqual(row["total"], money(UNIT * 28))
        self.assertEqual(self.bucket(body, "0-30"), UNIT * 8)
        self.assertEqual(self.bucket(body, "31-60"), UNIT * 5)
        self.assertEqual(self.bucket(body, "61-90"), UNIT * 9)
        self.assertEqual(self.bucket(body, "90+"), UNIT * 6)
        self.assertEqual(row["oldest_open_date"], self.ago(91).isoformat())

    def test_global_buckets_sum_across_customers(self):
        a, b = self.cust(), self.cust(opening="40.00")
        self.inv(a, 5)
        self.inv(b, 120, qty=2)
        body = self.ok()
        self.assertEqual(self.bucket(body, "opening"), Decimal("40.00"))
        self.assertEqual(self.bucket(body, "0-30"), UNIT)
        self.assertEqual(self.bucket(body, "90+"), UNIT * 2)
        self.assertEqual(sum(D(x["amount"]) for x in body["buckets"]), D(body["total_outstanding"]))
        self.assertEqual(D(body["total_outstanding"]), Decimal("40.00") + UNIT * 3)

    def test_customer_total_is_sum_of_its_columns(self):
        c = self.cust(opening="10.00")
        self.inv(c, 5)
        self.inv(c, 45)
        self.inv(c, 75)
        self.inv(c, 130)
        row = self.row(self.ok(), c)
        parts = sum(D(row[k]) for k in ("opening", "b0_30", "b31_60", "b61_90", "b90_plus"))
        self.assertEqual(parts, D(row["total"]))


class AdvanceTests(ReceivablesBase):
    def test_advance_excluded_from_buckets_and_reported(self):
        c = self.cust()
        self.inv(c, 10)
        self.pay(c, "300.00")  # 182.00 more than owed
        body = self.ok()
        self.assertIsNone(self.row(body, c))
        self.assertEqual(body["advances"], "182.00")
        self.assertEqual(body["total_outstanding"], "0.00")
        for b in body["buckets"]:
            self.assertEqual(b["amount"], "0.00", b["key"])

    def test_payment_without_any_debit_is_advance(self):
        c = self.cust()
        self.pay(c, "300.00")
        body = self.ok()
        self.assertIsNone(self.row(body, c))
        self.assertEqual(body["advances"], "300.00")

    def test_advance_does_not_offset_other_customers(self):
        a, b = self.cust(), self.cust()
        self.inv(a, 10)
        self.pay(b, "1000.00")
        body = self.ok()
        self.assertEqual(self.row(body, a)["total"], money(UNIT))
        self.assertEqual(body["total_outstanding"], money(UNIT))
        self.assertEqual(body["advances"], "1000.00")
        self.assertEqual(D(body["check"]["aging_net_total"]), UNIT - Decimal("1000.00"))


class OverdueTests(ReceivablesBase):
    def test_overdue_null_when_credit_days_zero(self):
        c = self.cust(credit_days=0)
        self.inv(c, 200)
        row = self.row(self.ok(), c)
        self.assertIsNone(row["overdue"])

    def test_overdue_computed_when_credit_days_positive(self):
        c = self.cust(credit_days=30)
        self.inv(c, 31, qty=1)  # older than 30 days -> overdue
        self.inv(c, 30, qty=2)  # exactly 30 days -> not yet overdue
        self.inv(c, 5, qty=4)
        row = self.row(self.ok(), c)
        self.assertEqual(row["overdue"], money(UNIT))

    def test_overdue_zero_string_when_nothing_overdue(self):
        c = self.cust(credit_days=30)
        self.inv(c, 5)
        self.assertEqual(self.row(self.ok(), c)["overdue"], "0.00")

    def test_overdue_uses_remaining_amount_after_fifo(self):
        c = self.cust(credit_days=30)
        self.inv(c, 60)
        self.inv(c, 5)
        self.pay(c, "100.00")  # leaves 18 of the old invoice
        self.assertEqual(self.row(self.ok(), c)["overdue"], "18.00")

    def test_opening_balance_is_not_counted_overdue(self):
        c = self.cust(opening="500.00", credit_days=30)
        self.assertEqual(self.row(self.ok(), c)["overdue"], "0.00")

    def test_total_overdue_sums_customers_with_credit_days(self):
        a = self.cust(credit_days=30)
        b = self.cust(credit_days=0)
        d = self.cust(credit_days=10)
        self.inv(a, 50)
        self.inv(b, 50)
        self.inv(d, 20, qty=2)
        body = self.ok()
        self.assertEqual(body["total_overdue"], money(UNIT + UNIT * 2))


class OverLimitTests(ReceivablesBase):
    def test_over_limit_rules(self):
        over, equal, nolimit = self.cust(), self.cust(), self.cust()
        for c in (over, equal, nolimit):
            self.inv(c, 10, qty=2)  # 236.00
        # Limits are set afterwards: create_invoice itself enforces the limit.
        Customer.objects.filter(pk=over.pk).update(credit_limit=Decimal("200.00"))
        Customer.objects.filter(pk=equal.pk).update(credit_limit=Decimal("236.00"))
        Customer.objects.filter(pk=nolimit.pk).update(credit_limit=Decimal("0.00"))
        body = self.ok()
        self.assertIs(self.row(body, over)["over_limit"], True)
        self.assertIs(self.row(body, equal)["over_limit"], False)
        self.assertIs(self.row(body, nolimit)["over_limit"], False)


class ListingTests(ReceivablesBase):
    def test_zero_total_customers_omitted(self):
        zero = self.cust()
        listed = self.cust()
        self.inv(listed, 3)
        ids = [c["id"] for c in self.ok()["customers"]]
        self.assertIn(listed.pk, ids)
        self.assertNotIn(zero.pk, ids)

    def test_sorted_by_total_descending(self):
        small = self.cust("Small")
        big = self.cust("Big")
        mid = self.cust("Mid")
        self.inv(small, 5, qty=1)
        self.inv(big, 5, qty=5)
        self.inv(mid, 5, qty=3)
        ids = [c["id"] for c in self.ok()["customers"]]
        self.assertEqual(ids, [big.pk, mid.pk, small.pk])


class DsoTests(ReceivablesBase):
    def test_dso_math_credit_sales_only(self):
        c = self.cust()
        self.inv(c, 10)  # 118 credit sale, in window
        self.inv(c, 100, qty=2)  # 236, outside the 90 day window
        self.inv(c, 5, payment_type="cash")  # cash: not a credit sale, nets to zero
        body = self.ok()
        self.assertEqual(body["dso"]["days"], 90)
        self.assertEqual(body["dso"]["credit_sales"], money(UNIT))
        # total 354 / credit sales 118 * 90
        self.assertEqual(body["dso"]["value"], "270.0")

    def test_dso_window_is_exclusive_of_today_minus_days(self):
        c = self.cust()
        self.inv(c, 89)  # inside (today-90, today]
        self.inv(c, 90, qty=2)  # exactly today-90: outside
        body = self.ok(dso_days=90)
        self.assertEqual(body["dso"]["credit_sales"], money(UNIT))

    def test_dso_honours_dso_days_param(self):
        c = self.cust()
        self.inv(c, 10)
        self.inv(c, 50)
        body = self.ok(dso_days=30)
        self.assertEqual(body["dso"]["days"], 30)
        self.assertEqual(body["dso"]["credit_sales"], money(UNIT))
        # total 236 / 118 * 30
        self.assertEqual(body["dso"]["value"], "60.0")

    def test_dso_credit_sales_net_of_credit_notes(self):
        c = self.cust()
        invoice = self.inv(c, 10, qty=2)  # 236
        self.credit_note(invoice, 1)  # net 118
        body = self.ok()
        self.assertEqual(body["dso"]["credit_sales"], money(UNIT))
        self.assertEqual(body["dso"]["value"], "90.0")

    def test_dso_ignores_draft_and_cancelled_invoices(self):
        c = self.cust()
        self.inv(c, 10)
        self.inv(c, 10, state=Invoice.STATE_DRAFT)
        cancelled = self.inv(c, 10)
        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="ar test")
        self.assertEqual(self.ok()["dso"]["credit_sales"], money(UNIT))

    def test_dso_null_when_no_credit_sales(self):
        c = self.cust()
        self.inv(c, 200)  # outstanding, but no credit sales in the window
        body = self.ok()
        self.assertEqual(body["dso"]["credit_sales"], "0.00")
        self.assertIsNone(body["dso"]["value"])

    def test_dso_numerator_uses_only_positive_balances(self):
        a, b = self.cust(), self.cust()
        self.inv(a, 10)
        self.pay(b, "5000.00")  # advance must not reduce the numerator
        body = self.ok()
        self.assertEqual(body["dso"]["value"], "90.0")


class ReconciliationCheckTests(ReceivablesBase):
    def build_mixed_book(self):
        customers = {}
        # 1. opening only
        customers["opening"] = self.cust(opening="250.00")
        # 2. partial linked payment
        c = customers["partial"] = self.cust(credit_days=30)
        self.pay(c, "40.00", invoice=self.inv(c, 45, qty=2))
        # 3. on-account payment, opening + invoices
        c = customers["fifo"] = self.cust(opening="300.00")
        self.inv(c, 80)
        self.inv(c, 20, qty=3)
        self.pay(c, "400.00")
        # 4. debit note + credit note
        c = customers["notes"] = self.cust()
        self.debit_note(c, "55.55", days_ago=33)
        self.credit_note(self.inv(c, 100, qty=4), 1)
        # 5. reversals (linked and on-account)
        c = customers["reversals"] = self.cust()
        linked = self.pay(c, UNIT, invoice=self.inv(c, 65))
        self.reverse(linked, "60.00")
        onacct = self.pay(c, "70.00")
        self.reverse(onacct, "30.00")
        # 6. advance
        c = customers["advance"] = self.cust()
        self.inv(c, 15)
        self.pay(c, "500.00")
        # 7. cash invoice only
        c = customers["cash"] = self.cust()
        self.inv(c, 7, payment_type="cash")
        # 8. draft + cancelled
        c = customers["voided"] = self.cust()
        self.inv(c, 7, state=Invoice.STATE_DRAFT)
        cancel_invoice(invoice_id=self.inv(c, 7).pk, cancelled_by=self.admin, reason="ar test")
        # 9. nothing at all
        customers["empty"] = self.cust()
        return customers

    def test_check_matches_customer_outstanding_balance(self):
        self.build_mixed_book()
        body = self.ok()
        expected = sum((c.outstanding_balance for c in Customer.objects.all()), Decimal("0.00"))
        self.assertEqual(D(body["check"]["customer_balance_total"]), expected)
        self.assertEqual(body["check"]["difference"], "0.00")
        self.assertEqual(
            D(body["check"]["aging_net_total"]),
            D(body["total_outstanding"]) - D(body["advances"]),
        )
        self.assertEqual(D(body["check"]["aging_net_total"]), expected)
        for key in ("customer_balance_total", "aging_net_total", "difference"):
            self.assertRegex(body["check"][key], MONEY_RE)

    def test_totals_are_consistent_with_customer_rows(self):
        customers = self.build_mixed_book()
        body = self.ok()
        self.assertEqual(
            sum(D(c["total"]) for c in body["customers"]), D(body["total_outstanding"])
        )
        self.assertEqual(
            sum(D(b["amount"]) for b in body["buckets"]), D(body["total_outstanding"])
        )
        self.assertTrue(all(D(c["total"]) > 0 for c in body["customers"]))
        listed = {c["id"] for c in body["customers"]}
        for name in ("advance", "cash", "voided", "empty"):
            self.assertNotIn(customers[name].pk, listed, name)
        for name in ("opening", "partial", "fifo", "notes", "reversals"):
            self.assertIn(customers[name].pk, listed, name)
        totals = [D(c["total"]) for c in body["customers"]]
        self.assertEqual(totals, sorted(totals, reverse=True))

    def test_each_listed_customer_total_equals_its_outstanding_balance(self):
        self.build_mixed_book()
        body = self.ok()
        for row in body["customers"]:
            customer = Customer.objects.get(pk=row["id"])
            self.assertEqual(D(row["total"]), customer.outstanding_balance, customer.name)
            parts = sum(D(row[k]) for k in ("opening", "b0_30", "b31_60", "b61_90", "b90_plus"))
            self.assertEqual(parts, D(row["total"]), customer.name)

    def test_advances_equal_sum_of_negative_balances(self):
        self.build_mixed_book()
        body = self.ok()
        negatives = sum(
            (-c.outstanding_balance for c in Customer.objects.all() if c.outstanding_balance < 0),
            Decimal("0.00"),
        )
        self.assertEqual(D(body["advances"]), negatives)
