"""Contract tests for the credit-risk endpoints (see analytics/API.md, Phase 4).

    GET /api/analytics/customers/<id>/credit-risk/        (admin only)
    GET /api/analytics/customers/<id>/credit-risk-band/   (staff + admin, band only)

Every sale is 1 x 100.00 + 18% GST = 118.00 per unit, so an invoice of N units
totals 118.00 * N. "Today" is the real local date; invoice dates are set by patching
``timezone.now`` while the invoice is created, payment dates by updating the row.
Credit limits are applied after the invoices exist, because ``create_invoice``
itself enforces the limit.
"""

import datetime
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, DebitNote, Invoice, Payment
from billing.services import (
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

UNIT = Decimal("118.00")
FIRST_REASON_UNKNOWN = "Fewer than 3 credit bills in the last year."


def url(pk, band=False):
    return f"/api/analytics/customers/{pk}/credit-risk{'-band' if band else ''}/"


class RiskBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="cr-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="cr-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="CR Business",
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
            name="CR Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.product = Product.objects.create(
            name="CR Product",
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
            invoice_date=datetime.date(2024, 1, 1),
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

    def cust(self, *, opening="0", credit_limit="0", credit_days=30):
        self._n += 1
        return Customer.objects.create(
            name=f"CR Customer {self._n}",
            state_code="27",
            opening_balance=Decimal(opening),
            credit_limit=Decimal(credit_limit),
            credit_days=credit_days,
        )

    def set_limit(self, customer, limit):
        Customer.objects.filter(pk=customer.pk).update(credit_limit=Decimal(str(limit)))

    def inv(self, customer, age=0, qty=1, payment_type="credit", state=Invoice.STATE_POSTED):
        with self.at(self.ago(age)):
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

    def pay(self, customer, amount, age=0, invoice=None):
        """Create a payment dated ``age`` days ago."""
        with self.at(self.ago(age)):
            payment = create_payment(
                customer=customer, invoice=invoice, amount=Decimal(amount), actor=self.admin
            )
        self.assertEqual(payment.payment_date, self.ago(age))
        return payment

    def reverse(self, payment, amount):
        return reverse_payment(
            payment_id=payment.pk, amount=Decimal(amount), reversed_by=self.admin, reason="cr test"
        )

    def credit_note(self, invoice, qty):
        line = invoice.line_items.get()
        return create_credit_note(
            original_invoice=invoice,
            reason="cr test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": self.product, "quantity": Decimal(qty)}
            ],
        )

    def debit_note(self, customer, amount, age=0):
        with self.at(self.ago(age)):
            return DebitNote.objects.create(
                customer=customer, amount=Decimal(amount), reason="cr test", created_by=self.admin
            )

    def mixed(self, customer, late, ontime, age=60):
        """Invoices all dated ``age`` days ago. ``late`` ones stay unpaid, ``ontime``
        ones are paid in full, linked, on their own invoice date (0 days to settle)."""
        for qty in late:
            self.inv(customer, age, qty)
        for qty in ontime:
            invoice = self.inv(customer, age, qty)
            self.pay(customer, UNIT * qty, age=age, invoice=invoice)

    def three_unpaid(self, customer, age=40, qty=1):
        return [self.inv(customer, age, qty) for _ in range(3)]

    # ---- requests -------------------------------------------------------
    def risk(self, customer):
        response = self.client.get(url(customer.pk))
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()

    def band(self, customer):
        response = self.client.get(url(customer.pk, band=True))
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()

    def overdue(self, customer):
        return self.risk(customer)["factors"]["overdue"]


class PermissionTests(RiskBase):
    def test_full_endpoint_anonymous_is_403(self):
        c = self.cust()
        self.assertEqual(APIClient().get(url(c.pk)).status_code, 403)

    def test_full_endpoint_staff_is_403_and_leaks_nothing(self):
        c = self.cust()
        self.client.force_authenticate(self.staff)
        response = self.client.get(url(c.pk))
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("factors", response.json())
        self.assertNotIn("score", response.json())

    def test_full_endpoint_admin_is_200(self):
        c = self.cust()
        self.assertEqual(self.client.get(url(c.pk)).status_code, 200)

    def test_band_endpoint_anonymous_is_403(self):
        c = self.cust()
        self.assertEqual(APIClient().get(url(c.pk, band=True)).status_code, 403)

    def test_band_endpoint_staff_is_200(self):
        c = self.cust()
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.client.get(url(c.pk, band=True)).status_code, 200)

    def test_band_endpoint_admin_is_200(self):
        c = self.cust()
        self.assertEqual(self.client.get(url(c.pk, band=True)).status_code, 200)

    def test_unknown_customer_is_404_on_both(self):
        self.assertEqual(self.client.get(url(999999)).status_code, 404)
        self.assertEqual(self.client.get(url(999999, band=True)).status_code, 404)
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.client.get(url(999999, band=True)).status_code, 404)

    def test_archived_customer_is_served(self):
        c = self.cust()
        Customer.objects.filter(pk=c.pk).update(is_active=False)
        self.assertEqual(self.client.get(url(c.pk)).status_code, 200)
        self.assertEqual(self.client.get(url(c.pk, band=True)).status_code, 200)


class ShapeTests(RiskBase):
    def test_band_endpoint_returns_exactly_customer_id_and_band(self):
        c = self.cust(credit_limit="1000")
        self.three_unpaid(c)
        self.client.force_authenticate(self.staff)
        body = self.band(c)
        self.assertEqual(set(body), {"customer_id", "band"})
        self.assertEqual(body["customer_id"], c.pk)
        self.assertIn(body["band"], {"low", "medium", "high", "unknown"})

    def test_band_endpoint_for_staff_has_no_money_text(self):
        c = self.cust()
        self.three_unpaid(c)
        self.client.force_authenticate(self.staff)
        raw = self.client.get(url(c.pk, band=True)).content.decode()
        for needle in ("score", "factors", "reasons", "outstanding", "credit_limit", "354"):
            self.assertNotIn(needle, raw)

    def test_full_payload_shape(self):
        c = self.cust(credit_limit="1000", credit_days=30)
        self.three_unpaid(c)
        body = self.risk(c)
        self.assertEqual(
            body["customer"],
            {"id": c.pk, "name": c.name, "credit_limit": "1000.00", "credit_days": 30},
        )
        self.assertEqual(body["as_of"], self.today.isoformat())
        self.assertIsInstance(body["score"], int)
        self.assertIn(body["band"], {"low", "medium", "high"})
        self.assertIs(body["enough_data"], True)
        self.assertEqual(body["scored_invoices"], 3)
        self.assertEqual(set(body["factors"]), {"exposure", "overdue", "delay"})
        self.assertEqual(
            set(body["factors"]["exposure"]), {"value", "outstanding", "credit_limit", "source"}
        )
        self.assertEqual(
            set(body["factors"]["overdue"]),
            {"value", "invoices_due", "late_or_open", "due_value", "late_value"},
        )
        self.assertEqual(
            set(body["factors"]["delay"]),
            {"value", "avg_days_to_settle", "terms_days", "terms_source"},
        )
        self.assertIsInstance(body["reasons"], list)
        self.assertIn("100", body["formula"])
        self.assertIn("cube root", body["formula"])
        self.assertEqual(body["factors"]["exposure"]["outstanding"], "354.00")
        self.assertEqual(body["factors"]["exposure"]["credit_limit"], "1000.00")

    def test_band_equals_full_band_for_several_fixtures(self):
        fixtures = []
        fixtures.append(self.cust())  # no history -> unknown
        c = self.cust()  # score 50 -> medium
        self.mixed(c, [1, 1], [1, 1])
        self.set_limit(c, 472)
        fixtures.append(c)
        c = self.cust()  # high
        self.three_unpaid(c, age=100)
        self.set_limit(c, 100)
        fixtures.append(c)
        c = self.cust()  # low (always on time)
        self.mixed(c, [], [1, 1, 1])
        fixtures.append(c)
        c = self.cust()  # unknown (2 invoices)
        self.inv(c, 50)
        self.inv(c, 50)
        fixtures.append(c)
        seen = set()
        for customer in fixtures:
            full = self.risk(customer)["band"]
            self.assertEqual(self.band(customer)["band"], full)
            seen.add(full)
        self.assertEqual(seen, {"unknown", "medium", "high", "low"})


class TermsTests(RiskBase):
    def test_zero_credit_days_uses_default_30(self):
        c = self.cust(credit_days=0)
        self.three_unpaid(c)
        delay = self.risk(c)["factors"]["delay"]
        self.assertEqual(delay["terms_days"], 30)
        self.assertEqual(delay["terms_source"], "default")

    def test_customer_credit_days_used(self):
        c = self.cust(credit_days=45)
        self.three_unpaid(c)
        delay = self.risk(c)["factors"]["delay"]
        self.assertEqual(delay["terms_days"], 45)
        self.assertEqual(delay["terms_source"], "customer")

    def test_due_date_uses_terms(self):
        c = self.cust(credit_days=45)
        self.three_unpaid(c, age=40)  # not due under 45 days
        self.assertEqual(self.overdue(c)["invoices_due"], 0)
        c2 = self.cust(credit_days=0)
        self.three_unpaid(c2, age=40)  # due under the default 30
        self.assertEqual(self.overdue(c2)["invoices_due"], 3)


class SettlementWalkTests(RiskBase):
    def test_linked_payment_on_time(self):
        c = self.cust()
        invoices = [self.inv(c, 100) for _ in range(3)]
        for invoice in invoices:
            self.pay(c, UNIT, age=80, invoice=invoice)  # 20 days, terms 30
        o = self.overdue(c)
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (3, 0))
        self.assertEqual(o["value"], "0.000")
        self.assertEqual(o["late_value"], "0.00")
        self.assertEqual(o["due_value"], "354.00")

    def test_linked_payment_exactly_on_due_date_is_on_time(self):
        c = self.cust()
        for _ in range(3):
            invoice = self.inv(c, 100)
            self.pay(c, UNIT, age=70, invoice=invoice)  # due = today-70
        self.assertEqual(self.overdue(c)["late_or_open"], 0)

    def test_linked_payment_one_day_after_due_is_late(self):
        c = self.cust()
        for _ in range(3):
            invoice = self.inv(c, 100)
            self.pay(c, UNIT, age=69, invoice=invoice)
        self.assertEqual(self.overdue(c)["late_or_open"], 3)

    def test_mix_of_on_time_late_and_open(self):
        c = self.cust()
        a, b, _open = (self.inv(c, 100) for _ in range(3))
        self.pay(c, UNIT, age=80, invoice=a)  # on time
        self.pay(c, UNIT, age=60, invoice=b)  # 40 days: late
        o = self.overdue(c)
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (3, 2))
        self.assertEqual(o["due_value"], "354.00")
        self.assertEqual(o["late_value"], "236.00")
        self.assertEqual(o["value"], "0.667")

    def test_partial_payment_leaves_invoice_open_and_late(self):
        c = self.cust()
        a, b, d = (self.inv(c, 100) for _ in range(3))
        self.pay(c, UNIT, age=90, invoice=a)
        self.pay(c, UNIT, age=90, invoice=b)
        self.pay(c, "50.00", age=90, invoice=d)  # 68.00 still owed
        o = self.overdue(c)
        self.assertEqual(o["late_or_open"], 1)
        self.assertEqual(o["late_value"], "118.00")

    def test_on_account_payment_settles_oldest_invoice_fifo_on_its_date(self):
        c = self.cust()
        for age in (100, 90, 80):
            self.inv(c, age)
        self.pay(c, UNIT, age=75)  # on account; oldest (due today-70) settled in time
        o = self.overdue(c)
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (3, 2))

    def test_on_account_payment_after_due_is_late_for_oldest(self):
        c = self.cust()
        for age in (100, 90, 80):
            self.inv(c, age)
        self.pay(c, UNIT, age=65)  # oldest due today-70: settled late
        self.assertEqual(self.overdue(c)["late_or_open"], 3)

    def test_linked_overpayment_carries_to_oldest_open_invoice(self):
        c = self.cust()
        a = self.inv(c, 100)
        b = self.inv(c, 90)
        d = self.inv(c, 80)
        # Linked to d for far more than d: d settles, the excess flows FIFO to a (118)
        # then part of b, all on the payment date (today-75, before a is due at today-70).
        Payment.objects.create(
            customer=c, invoice=d, amount=Decimal("300.00"), payment_date=self.ago(75)
        )
        o = self.overdue(c)
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (3, 1))
        self.assertEqual(o["late_value"], "118.00")  # b only, still open
        self.assertIsNotNone(a.pk)
        self.assertIsNotNone(b.pk)

    def test_payment_reversal_reopens_invoice(self):
        c = self.cust()
        a, b, d = (self.inv(c, 100) for _ in range(3))
        for invoice in (a, b):
            self.pay(c, UNIT, age=90, invoice=invoice)
        paid = self.pay(c, UNIT, age=90, invoice=d)
        self.assertEqual(self.overdue(c)["late_or_open"], 0)
        self.reverse(paid, UNIT)
        o = self.overdue(c)
        self.assertEqual(o["late_or_open"], 1)
        self.assertEqual(o["late_value"], "118.00")

    def test_partial_reversal_counts_net_amount(self):
        c = self.cust()
        a, b, d = (self.inv(c, 100) for _ in range(3))
        for invoice in (a, b):
            self.pay(c, UNIT, age=90, invoice=invoice)
        paid = self.pay(c, UNIT, age=90, invoice=d)
        self.reverse(paid, "18.00")  # net 100 of 118: still open
        self.assertEqual(self.overdue(c)["late_or_open"], 1)

    def test_credit_note_reduces_invoice_value(self):
        c = self.cust()
        a = self.inv(c, 100, qty=2)  # 236
        self.credit_note(a, 1)  # net 118
        self.pay(c, UNIT, age=90, invoice=a)  # settles the net value in time
        b = self.inv(c, 100)
        d = self.inv(c, 100)
        self.pay(c, UNIT, age=90, invoice=b)
        self.pay(c, UNIT, age=90, invoice=d)
        o = self.overdue(c)
        self.assertEqual(o["late_or_open"], 0)
        self.assertEqual(o["due_value"], "354.00")  # 118 x 3, not 236 + 236

    def test_fully_credited_invoice_is_not_scored(self):
        c = self.cust()
        self.credit_note(self.inv(c, 100), 1)  # V = 0 -> skipped
        self.three_unpaid(c, age=100)
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 3)

    def test_opening_balance_is_settled_before_invoices(self):
        c = self.cust(opening="118.00")
        for _ in range(3):
            self.inv(c, 100)
        self.pay(c, UNIT, age=95)  # on account: clears the opening balance, not an invoice
        self.assertEqual(self.overdue(c)["late_or_open"], 3)
        # Control: with no opening balance the same payment settles an invoice in time.
        control = self.cust()
        for _ in range(3):
            self.inv(control, 100)
        self.pay(control, UNIT, age=95)
        self.assertEqual(self.overdue(control)["late_or_open"], 2)

    def test_negative_opening_balance_is_a_credit(self):
        c = self.cust(opening="-118.00")
        for _ in range(3):
            self.inv(c, 100)
        # The credit waits and applies to the oldest invoice when it arises (its own date).
        self.assertEqual(self.overdue(c)["late_or_open"], 2)

    def test_debit_note_participates_in_fifo(self):
        c = self.cust()
        self.debit_note(c, "100.00", age=100)  # older than the invoices
        for _ in range(3):
            self.inv(c, 90)
        self.pay(c, UNIT, age=85)  # 100 to the debit note, 18 to the first invoice
        self.assertEqual(self.overdue(c)["late_or_open"], 3)
        control = self.cust()
        for _ in range(3):
            self.inv(control, 90)
        self.pay(control, UNIT, age=85)
        self.assertEqual(self.overdue(control)["late_or_open"], 2)

    def test_invoice_not_yet_due_is_excluded_from_overdue(self):
        c = self.cust()
        self.inv(c, 100)
        self.inv(c, 100)
        self.inv(c, 10)  # due in 20 days
        body = self.risk(c)
        o = body["factors"]["overdue"]
        self.assertEqual(body["scored_invoices"], 3)
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (2, 2))
        self.assertEqual(o["due_value"], "236.00")

    def test_three_bills_none_due_yet_is_unknown_with_its_own_reason(self):
        c = self.cust()
        self.inv(c, 5)
        self.inv(c, 4)
        self.inv(c, 3)
        body = self.risk(c)
        self.assertEqual(body["band"], "unknown")
        self.assertIsNone(body["score"])
        self.assertEqual(body["reasons"][0], "No credit bill has reached its due date yet.")

    def test_invoice_due_today_counts_as_due(self):
        c = self.cust()
        self.three_unpaid(c, age=30)  # due_date == today
        self.assertEqual(self.overdue(c)["invoices_due"], 3)
        c2 = self.cust()
        self.three_unpaid(c2, age=29)
        self.assertEqual(self.overdue(c2)["invoices_due"], 0)

    def test_nothing_due_means_unknown_with_null_overdue(self):
        c = self.cust()
        self.three_unpaid(c, age=5)
        body = self.risk(c)
        self.assertIsNone(body["factors"]["overdue"]["value"])
        self.assertIsNone(body["score"])
        self.assertEqual(body["band"], "unknown")
        self.assertIs(body["enough_data"], False)
        self.assertEqual(self.band(c)["band"], "unknown")


class FactorTests(RiskBase):
    def test_exposure_with_limit(self):
        c = self.cust()
        self.three_unpaid(c)  # outstanding 354.00
        self.set_limit(c, 1000)
        e = self.risk(c)["factors"]["exposure"]
        self.assertEqual(e["value"], "0.354")
        self.assertEqual(e["source"], "limit")
        self.assertEqual(e["outstanding"], "354.00")
        self.assertEqual(e["credit_limit"], "1000.00")

    def test_exposure_capped_at_one(self):
        c = self.cust()
        self.three_unpaid(c)
        self.set_limit(c, 100)
        self.assertEqual(self.risk(c)["factors"]["exposure"]["value"], "1.000")

    def test_exposure_zero_when_outstanding_not_positive(self):
        c = self.cust()
        self.three_unpaid(c)
        self.pay(c, "1000.00")  # advance: outstanding becomes negative
        self.set_limit(c, 1000)
        e = self.risk(c)["factors"]["exposure"]
        self.assertEqual(e["value"], "0.000")
        self.assertEqual(e["source"], "limit")

    def test_exposure_zero_when_outstanding_exactly_zero(self):
        c = self.cust(credit_limit="1000")
        self.assertEqual(self.risk(c)["factors"]["exposure"]["value"], "0.000")

    def test_no_limit_with_balance_is_half(self):
        c = self.cust(credit_limit="0")
        self.three_unpaid(c)
        e = self.risk(c)["factors"]["exposure"]
        self.assertEqual(e["value"], "0.500")
        self.assertEqual(e["source"], "no_limit")

    def test_no_limit_without_balance_is_zero(self):
        c = self.cust(credit_limit="0")
        e = self.risk(c)["factors"]["exposure"]
        self.assertEqual(e["value"], "0.000")
        self.assertEqual(e["source"], "no_limit")
        c2 = self.cust(credit_limit="0")
        self.three_unpaid(c2)
        self.pay(c2, "1000.00")
        self.assertEqual(self.risk(c2)["factors"]["exposure"]["value"], "0.000")

    def test_delay_capped_at_one(self):
        c = self.cust()
        self.three_unpaid(c, age=100)  # 100 days > 2 x 30
        d = self.risk(c)["factors"]["delay"]
        self.assertEqual(d["avg_days_to_settle"], "100.0")
        self.assertEqual(d["value"], "1.000")

    def test_delay_exactly_twice_terms_is_one(self):
        c = self.cust()
        self.three_unpaid(c, age=60)
        self.assertEqual(self.risk(c)["factors"]["delay"]["value"], "1.000")

    def test_unsettled_invoices_use_today_for_avg_days(self):
        c = self.cust()
        self.three_unpaid(c, age=40)
        d = self.risk(c)["factors"]["delay"]
        self.assertEqual(d["avg_days_to_settle"], "40.0")
        self.assertEqual(d["value"], "0.667")

    def test_settled_invoices_use_settle_date(self):
        c = self.cust()
        for _ in range(3):
            invoice = self.inv(c, 100)
            self.pay(c, UNIT, age=85, invoice=invoice)  # 15 days
        d = self.risk(c)["factors"]["delay"]
        self.assertEqual(d["avg_days_to_settle"], "15.0")
        self.assertEqual(d["value"], "0.250")

    def test_avg_days_never_negative(self):
        c = self.cust()
        for _ in range(3):
            invoice = self.inv(c, 50)
            self.pay(c, UNIT, age=50, invoice=invoice)  # same day
        d = self.risk(c)["factors"]["delay"]
        self.assertEqual(d["avg_days_to_settle"], "0.0")
        self.assertEqual(d["value"], "0.000")

    def test_value_weighting_of_overdue_and_delay(self):
        c = self.cust()
        big = self.inv(c, 100, qty=9)  # 1062.00, settled 40 days later: late
        small_a = self.inv(c, 100)
        small_b = self.inv(c, 100)
        self.pay(c, UNIT * 9, age=60, invoice=big)
        self.pay(c, UNIT, age=100, invoice=small_a)
        self.pay(c, UNIT, age=100, invoice=small_b)
        body = self.risk(c)
        o = body["factors"]["overdue"]
        self.assertEqual((o["invoices_due"], o["late_or_open"]), (3, 1))
        self.assertEqual(o["due_value"], "1298.00")
        self.assertEqual(o["late_value"], "1062.00")
        self.assertEqual(o["value"], "0.818")  # 1062 / 1298, not 1/3
        # (1062 x 40) / 1298 = 32.7 days, not the unweighted 13.3
        self.assertEqual(body["factors"]["delay"]["avg_days_to_settle"], "32.7")
        self.assertEqual(body["factors"]["delay"]["value"], "0.545")

    def test_small_late_bill_among_big_on_time_bills(self):
        c = self.cust()
        self.mixed(c, [1], [9, 9])  # late share = 118 / 2242 = 0.053
        o = self.overdue(c)
        self.assertEqual(o["late_or_open"], 1)
        self.assertEqual(o["value"], "0.053")


class ScoreTests(RiskBase):
    def test_hand_computed_geometric_mean_is_exact(self):
        # exposure 236/472 = 0.5, overdue 236/472 = 0.5, delay (60+60+0+0)/4/60 = 0.5
        c = self.cust()
        self.mixed(c, [1, 1], [1, 1])
        self.set_limit(c, 472)
        body = self.risk(c)
        f = body["factors"]
        self.assertEqual(f["exposure"]["value"], "0.500")
        self.assertEqual(f["overdue"]["value"], "0.500")
        self.assertEqual(f["delay"]["value"], "0.500")
        self.assertEqual(f["delay"]["avg_days_to_settle"], "30.0")
        self.assertEqual(body["score"], 50)  # 100 x cbrt(0.125)
        self.assertEqual(body["band"], "medium")
        self.assertIs(body["enough_data"], True)

    def test_all_factors_one_scores_100_high(self):
        c = self.cust()
        self.three_unpaid(c, age=100)
        self.set_limit(c, 100)
        body = self.risk(c)
        self.assertEqual(body["score"], 100)
        self.assertEqual(body["band"], "high")

    def test_no_limit_score_uses_half_exposure(self):
        c = self.cust(credit_limit="0")
        self.three_unpaid(c, age=100)  # overdue 1, delay 1, exposure 0.5
        body = self.risk(c)
        self.assertEqual(body["score"], 79)  # 100 x cbrt(0.5) = 79.37
        self.assertEqual(body["band"], "high")

    def test_zero_overdue_factor_gives_score_zero_low(self):
        c = self.cust()
        for _ in range(3):
            invoice = self.inv(c, 100)
            self.pay(c, UNIT, age=90, invoice=invoice)
        self.set_limit(c, 1000)
        body = self.risk(c)
        self.assertEqual(body["factors"]["overdue"]["value"], "0.000")
        self.assertEqual(body["score"], 0)
        self.assertEqual(body["band"], "low")
        self.assertIs(body["enough_data"], True)

    def test_zero_exposure_factor_gives_score_zero_low(self):
        c = self.cust()
        self.three_unpaid(c, age=100)
        self.pay(c, "1000.00")  # settles all three late, leaves an advance
        self.set_limit(c, 1000)
        body = self.risk(c)
        self.assertEqual(body["factors"]["exposure"]["value"], "0.000")
        self.assertEqual(body["factors"]["overdue"]["value"], "1.000")
        self.assertEqual(body["score"], 0)
        self.assertEqual(body["band"], "low")

    def test_zero_delay_factor_gives_score_zero_low(self):
        c = self.cust()
        self.mixed(c, [], [1, 1, 1])  # paid on the invoice date: delay 0, overdue 0
        self.set_limit(c, 1000)
        body = self.risk(c)
        self.assertEqual(body["factors"]["delay"]["value"], "0.000")
        self.assertEqual(body["score"], 0)
        self.assertEqual(body["band"], "low")

    def _boundary(self, late, ontime, limit):
        c = self.cust()
        self.mixed(c, late, ontime)
        self.set_limit(c, limit)
        return self.risk(c)

    def test_band_boundary_60_is_high(self):
        # exposure = overdue = delay = 0.6 -> 100 x cbrt(0.216) = 60
        body = self._boundary([3], [1, 1], 590)
        self.assertEqual(body["factors"]["exposure"]["value"], "0.600")
        self.assertEqual(body["factors"]["overdue"]["value"], "0.600")
        self.assertEqual(body["factors"]["delay"]["value"], "0.600")
        self.assertEqual(body["score"], 60)
        self.assertEqual(body["band"], "high")

    def test_band_just_below_60_is_medium(self):
        body = self._boundary([3], [1, 1], "610.34")  # exposure 0.58 -> 59.3
        self.assertEqual(body["score"], 59)
        self.assertEqual(body["band"], "medium")

    def test_band_boundary_35_is_medium(self):
        # exposure = overdue = delay = 0.35 -> 35
        body = self._boundary([7], [6, 7], 2360)
        self.assertEqual(body["factors"]["exposure"]["value"], "0.350")
        self.assertEqual(body["factors"]["overdue"]["value"], "0.350")
        self.assertEqual(body["factors"]["delay"]["value"], "0.350")
        self.assertEqual(body["score"], 35)
        self.assertEqual(body["band"], "medium")

    def test_band_just_below_35_is_low(self):
        body = self._boundary([7], [6, 7], "2503.03")  # exposure 0.33 -> 34.3
        self.assertEqual(body["score"], 34)
        self.assertEqual(body["band"], "low")

    def test_band_endpoint_agrees_at_boundaries(self):
        for late, ontime, limit, expected in (
            ([3], [1, 1], 590, "high"),
            ([3], [1, 1], "610.34", "medium"),
            ([7], [6, 7], 2360, "medium"),
            ([7], [6, 7], "2503.03", "low"),
        ):
            body = self._boundary(late, ontime, limit)
            self.assertEqual(body["band"], expected)

    def test_score_is_rounded_half_up_integer(self):
        c = self.cust(credit_limit="0")
        self.three_unpaid(c, age=100)
        self.assertIs(type(self.risk(c)["score"]), int)


class NotEnoughDataTests(RiskBase):
    def test_no_invoices(self):
        c = self.cust(credit_limit="1000")
        body = self.risk(c)
        self.assertIsNone(body["score"])
        self.assertEqual(body["band"], "unknown")
        self.assertIs(body["enough_data"], False)
        self.assertEqual(body["scored_invoices"], 0)
        self.assertEqual(body["reasons"][0], FIRST_REASON_UNKNOWN)

    def test_two_scored_invoices_is_not_enough(self):
        c = self.cust(credit_limit="1000")
        self.inv(c, 100)
        self.inv(c, 100)
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 2)
        self.assertIsNone(body["score"])
        self.assertEqual(body["band"], "unknown")
        self.assertIs(body["enough_data"], False)
        self.assertEqual(body["reasons"][0], FIRST_REASON_UNKNOWN)
        # Factors that can be computed are still returned.
        self.assertEqual(body["factors"]["exposure"]["value"], "0.236")
        self.assertEqual(self.band(c)["band"], "unknown")

    def test_three_scored_invoices_is_enough(self):
        c = self.cust()
        self.three_unpaid(c, age=100)
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 3)
        self.assertIsNotNone(body["score"])
        self.assertIs(body["enough_data"], True)
        self.assertNotEqual(body["band"], "unknown")

    def test_cash_invoices_are_not_scored(self):
        c = self.cust()
        for _ in range(5):
            self.inv(c, 100, payment_type="cash")
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 0)
        self.assertEqual(body["band"], "unknown")

    def test_cash_invoices_do_not_count_toward_three(self):
        c = self.cust()
        self.inv(c, 100)
        self.inv(c, 100)
        self.inv(c, 100, payment_type="cash")
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 2)
        self.assertEqual(body["band"], "unknown")

    def test_draft_invoices_are_not_scored(self):
        c = self.cust()
        self.inv(c, 100)
        self.inv(c, 100)
        self.inv(c, 100, state=Invoice.STATE_DRAFT)
        self.assertEqual(self.risk(c)["scored_invoices"], 2)

    def test_window_is_364_days_inclusive(self):
        c = self.cust()
        for _ in range(3):
            self.inv(c, 364)
        self.assertEqual(self.risk(c)["scored_invoices"], 3)

    def test_invoices_older_than_364_days_are_not_scored(self):
        c = self.cust()
        self.inv(c, 364)
        self.inv(c, 364)
        self.inv(c, 365)
        body = self.risk(c)
        self.assertEqual(body["scored_invoices"], 2)
        self.assertEqual(body["band"], "unknown")
        self.assertIsNone(body["score"])


class ReasonTests(RiskBase):
    def test_reasons_in_exposure_overdue_delay_order(self):
        c = self.cust()
        self.mixed(c, [1, 1], [1, 1])
        self.set_limit(c, 472)
        reasons = self.risk(c)["reasons"]
        self.assertEqual(len(reasons), 3)
        self.assertTrue(reasons[0].startswith("Owes 50% of the credit limit"), reasons[0])
        self.assertTrue(
            reasons[1].startswith("2 of the last 4 credit bills were paid late or are still open"),
            reasons[1],
        )
        self.assertTrue(reasons[2].startswith("Takes 30"), reasons[2])
        self.assertIn("terms are 30 days", reasons[2])

    def test_zero_factors_have_no_reason(self):
        c = self.cust(credit_limit="1000")
        for _ in range(3):
            invoice = self.inv(c, 100)
            self.pay(c, UNIT, age=90, invoice=invoice)  # exposure 0, overdue 0, delay 10 days
        reasons = self.risk(c)["reasons"]
        self.assertEqual(len(reasons), 1)
        self.assertTrue(reasons[0].startswith("Takes 10"), reasons[0])

    def test_no_limit_exposure_reason_uses_indian_grouping(self):
        c = self.cust(credit_limit="0")
        for _ in range(3):
            self.inv(c, 100, qty=1000)  # 3,54,000 owed
        reasons = self.risk(c)["reasons"]
        self.assertTrue(
            reasons[0].startswith("No credit limit set; owes ₹3,54,000"), reasons[0]
        )

    def test_unknown_band_first_reason(self):
        c = self.cust(credit_limit="1000")
        self.inv(c, 50)
        self.assertEqual(self.risk(c)["reasons"][0], FIRST_REASON_UNKNOWN)

    def test_no_reasons_text_for_known_band_mentions_fewer_bills(self):
        c = self.cust()
        self.three_unpaid(c, age=100)
        self.assertNotIn(FIRST_REASON_UNKNOWN, self.risk(c)["reasons"])


class DisplayOnlyTests(RiskBase):
    def test_high_band_customer_can_still_get_a_posted_credit_invoice(self):
        c = self.cust(credit_limit="0")
        self.three_unpaid(c, age=100)
        self.assertEqual(self.band(c)["band"], "high")
        invoice = self.inv(c, 0, qty=2)
        self.assertEqual(invoice.state, Invoice.STATE_POSTED)
        self.assertEqual(invoice.payment_type, "credit")
        self.assertTrue(Invoice.objects.filter(pk=invoice.pk, state=Invoice.STATE_POSTED).exists())
        # The score keeps working afterwards and the invoice is simply a new scored bill.
        self.assertEqual(self.risk(c)["scored_invoices"], 4)

    def test_endpoints_are_read_only(self):
        c = self.cust()
        self.three_unpaid(c, age=100)
        before = (Invoice.objects.count(), Payment.objects.count(), Customer.objects.get(pk=c.pk).credit_limit)
        self.risk(c)
        self.band(c)
        after = (Invoice.objects.count(), Payment.objects.count(), Customer.objects.get(pk=c.pk).credit_limit)
        self.assertEqual(before, after)
        for verb in (self.client.post, self.client.put, self.client.patch, self.client.delete):
            self.assertEqual(verb(url(c.pk)).status_code, 405)


class QueryCountTests(RiskBase):
    def build(self, n):
        c = self.cust(credit_limit="100000")
        for i in range(n):
            invoice = self.inv(c, 200 - i * 5)
            self.pay(c, "50.00", age=190 - i * 5, invoice=invoice)
        self.pay(c, "20.00", age=3)  # on account
        return c

    def count(self, customer, band=False):
        self.client.get(url(customer.pk, band))  # warm any per-process caches
        with CaptureQueriesContext(connection) as ctx:
            response = self.client.get(url(customer.pk, band))
        self.assertEqual(response.status_code, 200)
        return len(ctx)

    def test_full_endpoint_query_count_is_constant(self):
        small = self.build(3)
        large = self.build(12)
        self.assertEqual(self.count(small), self.count(large))

    def test_band_endpoint_query_count_is_constant(self):
        small = self.build(3)
        large = self.build(12)
        self.assertEqual(self.count(small, band=True), self.count(large, band=True))

    def test_query_count_with_credit_notes_and_reversals(self):
        small = self.build(3)
        large = self.build(12)
        for customer in (small, large):
            invoices = list(Invoice.objects.filter(customer=customer).order_by("id")[:3])
            payment = Payment.objects.filter(customer=customer).order_by("id").first()
            self.reverse(payment, "10.00")
            self.credit_note(self.inv(customer, 20, qty=2), 1)
            self.debit_note(customer, "10.00", age=15)
            self.assertTrue(invoices)
        self.assertEqual(self.count(small), self.count(large))
