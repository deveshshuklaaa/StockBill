"""Contract tests for GET /api/analytics/customers/<id>/insights/ (see analytics/API.md).

Every sale is 1 x 100.00 + 18% GST per unit, so an invoice of N units has a net
taxable value of 100.00 * N (and a total of 118.00 * N). "Today" is pinned by
patching ``django.utils.timezone.now`` (also for the request). Invoice and payment
dates are set the same way while the row is created.
"""

import datetime
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, Invoice, Payment
from billing.services import create_credit_note, create_invoice, create_payment, reverse_payment
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

TODAY = datetime.date(2026, 6, 15)


def money(n):
    return f"{Decimal(n):.2f}"


class InsightsBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="ci-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="ci-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="CI Business",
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
            name="CI Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.product = Product.objects.create(
            name="CI Product",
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
        self.today = TODAY
        self._n = 0

    # ---- fixtures -------------------------------------------------------
    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def ago(self, days):
        return self.today - datetime.timedelta(days=days)

    def cust(self, name=None, *, credit_days=0):
        self._n += 1
        return Customer.objects.create(
            name=name or f"CI Customer {self._n}", state_code="27", credit_days=credit_days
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

    def pay(self, customer, amount, invoice=None, days_ago=0):
        with self.at(self.ago(days_ago)):
            return create_payment(
                customer=customer, invoice=invoice, amount=Decimal(amount), actor=self.admin
            )

    def credit_note(self, invoice, qty):
        line = invoice.line_items.get()
        with self.at(self.today):
            return create_credit_note(
                original_invoice=invoice,
                reason="ci test",
                created_by=self.admin,
                line_items=[
                    {"invoice_line_item": line, "product": self.product, "quantity": Decimal(qty)}
                ],
            )

    # ---- requests -------------------------------------------------------
    @staticmethod
    def url(customer_or_pk):
        pk = getattr(customer_or_pk, "pk", customer_or_pk)
        return reverse("analytics-customer-insights", kwargs={"pk": pk})

    def get(self, customer):
        with self.at(self.today):
            return self.client.get(self.url(customer))

    def ok(self, customer):
        response = self.get(customer)
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()


class PermissionTests(InsightsBase):
    def test_url_shape(self):
        self.assertEqual(self.url(5), "/api/analytics/customers/5/insights/")

    def test_anonymous_gets_403(self):
        c = self.cust()
        self.assertEqual(APIClient().get(self.url(c)).status_code, 403)

    def test_staff_gets_403(self):
        c = self.cust()
        self.client.force_authenticate(self.staff)
        response = self.get(c)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("orders", response.json())

    def test_admin_gets_200_with_documented_keys(self):
        c = self.cust("Key Co", credit_days=30)
        self.inv(c, 5)
        body = self.ok(c)
        for key in ("as_of", "customer", "orders", "payments", "mix", "trend", "rfm", "at_risk", "enough_data"):
            self.assertIn(key, body)
        self.assertEqual(body["as_of"], self.today.isoformat())
        self.assertEqual(
            body["customer"],
            {"id": c.pk, "name": "Key Co", "credit_days": 30, "is_active": True},
        )

    def test_unknown_id_is_404_with_detail(self):
        response = self.get(999999)
        self.assertEqual(response.status_code, 404)
        self.assertIn("detail", response.json())

    def test_archived_customer_is_served(self):
        c = self.cust()
        self.inv(c, 5)
        Customer.objects.filter(pk=c.pk).update(is_active=False)
        body = self.ok(c)
        self.assertIs(body["customer"]["is_active"], False)
        self.assertEqual(body["orders"]["total"], 1)


class OrdersTests(InsightsBase):
    def test_no_invoices(self):
        c = self.cust()
        orders = self.ok(c)["orders"]
        self.assertEqual(orders["total"], 0)
        self.assertEqual(orders["last_365"], 0)
        self.assertIsNone(orders["first_purchase"])
        self.assertIsNone(orders["last_purchase"])
        self.assertIsNone(orders["avg_days_between"])

    def test_single_invoice_avg_days_null(self):
        c = self.cust()
        self.inv(c, 20)
        orders = self.ok(c)["orders"]
        self.assertEqual(orders["total"], 1)
        self.assertEqual(orders["first_purchase"], self.ago(20).isoformat())
        self.assertEqual(orders["last_purchase"], self.ago(20).isoformat())
        self.assertIsNone(orders["avg_days_between"])

    def test_only_posted_invoices_counted(self):
        c = self.cust()
        self.inv(c, 10)
        self.inv(c, 8, state=Invoice.STATE_DRAFT)
        cancelled = self.inv(c, 6)
        from billing.services import cancel_invoice

        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="ci test")
        orders = self.ok(c)["orders"]
        self.assertEqual(orders["total"], 1)
        self.assertEqual(orders["last_365"], 1)
        self.assertEqual(orders["last_purchase"], self.ago(10).isoformat())

    def test_other_customers_invoices_not_counted(self):
        a, b = self.cust(), self.cust()
        self.inv(a, 10)
        self.inv(b, 5)
        self.inv(b, 4)
        self.assertEqual(self.ok(a)["orders"]["total"], 1)

    def test_last_365_boundary(self):
        c = self.cust()
        self.inv(c, 364)  # in
        self.inv(c, 365)  # out
        self.inv(c, 400)  # out
        orders = self.ok(c)["orders"]
        self.assertEqual(orders["total"], 3)
        self.assertEqual(orders["last_365"], 1)
        self.assertEqual(orders["first_purchase"], self.ago(400).isoformat())
        self.assertEqual(orders["last_purchase"], self.ago(364).isoformat())

    def test_avg_days_between_hand_computed(self):
        c = self.cust()
        for days in (100, 70, 10):
            self.inv(c, days)
        orders = self.ok(c)["orders"]
        # (100 - 10) / (3 - 1) = 45.0
        self.assertEqual(orders["avg_days_between"], "45.0")
        self.assertEqual(orders["first_purchase"], self.ago(100).isoformat())
        self.assertEqual(orders["last_purchase"], self.ago(10).isoformat())

    def test_avg_days_between_one_decimal(self):
        c = self.cust()
        for days in (20, 10, 0):
            self.inv(c, days)
        self.inv(c, 0)
        # (20 - 0) / (4 - 1) = 6.666... -> 6.7
        self.assertEqual(self.ok(c)["orders"]["avg_days_between"], "6.7")

    def test_fully_credited_invoice_still_counts_as_order(self):
        c = self.cust()
        self.credit_note(self.inv(c, 10), 1)
        orders = self.ok(c)["orders"]
        self.assertEqual(orders["total"], 1)
        self.assertEqual(orders["last_365"], 1)


class EnoughDataTests(InsightsBase):
    def test_false_with_two_orders(self):
        c = self.cust()
        self.inv(c, 10)
        self.inv(c, 5)
        self.assertIs(self.ok(c)["enough_data"], False)

    def test_true_with_three_orders(self):
        c = self.cust()
        for days in (10, 5, 1):
            self.inv(c, days)
        self.assertIs(self.ok(c)["enough_data"], True)

    def test_false_with_no_orders(self):
        self.assertIs(self.ok(self.cust())["enough_data"], False)


class PaymentTests(InsightsBase):
    def test_none_when_no_payments(self):
        c = self.cust()
        self.inv(c, 10)
        payments = self.ok(c)["payments"]
        self.assertIsNone(payments["avg_days_to_pay"])
        self.assertEqual(payments["payments_counted"], 0)

    def test_amount_weighted_mean(self):
        c = self.cust()
        a = self.inv(c, 60, qty=1)  # 118
        b = self.inv(c, 60, qty=4)  # 472
        self.pay(c, "100.00", invoice=a, days_ago=50)  # 10 days
        self.pay(c, "300.00", invoice=b, days_ago=30)  # 30 days
        payments = self.ok(c)["payments"]
        # (100*10 + 300*30) / 400 = 25.0 (a simple mean would be 20.0)
        self.assertEqual(payments["avg_days_to_pay"], "25.0")
        self.assertEqual(payments["payments_counted"], 2)

    def test_reversed_payments_count_only_their_unreversed_amount(self):
        c = self.cust()
        invoice = self.inv(c, 60, qty=4)  # 472
        bounced = self.pay(c, "200.00", invoice=invoice, days_ago=55)  # 5 days, fully reversed
        partly = self.pay(c, "200.00", invoice=invoice, days_ago=40)  # 20 days, half reversed
        self.pay(c, "100.00", invoice=invoice, days_ago=0)  # 60 days
        reverse_payment(payment_id=bounced.pk, amount=Decimal("200.00"), reversed_by=self.admin, reason="bounced")
        reverse_payment(payment_id=partly.pk, amount=Decimal("100.00"), reversed_by=self.admin, reason="part")
        payments = self.ok(c)["payments"]
        # (100*20 + 100*60) / 200 = 40.0; the bounced cheque drops out entirely.
        self.assertEqual(payments["avg_days_to_pay"], "40.0")
        self.assertEqual(payments["payments_counted"], 2)

    def test_payment_before_invoice_date_clamps_to_zero(self):
        c = self.cust()
        invoice = self.inv(c, 10)
        self.pay(c, "50.00", invoice=invoice, days_ago=20)  # 10 days before the bill
        payments = self.ok(c)["payments"]
        self.assertEqual(payments["avg_days_to_pay"], "0.0")
        self.assertEqual(payments["payments_counted"], 1)

    def test_clamped_payment_still_weighs_in_the_mean(self):
        c = self.cust()
        early = self.inv(c, 10)
        late = self.inv(c, 40)
        self.pay(c, "100.00", invoice=early, days_ago=20)  # clamps to 0
        self.pay(c, "100.00", invoice=late, days_ago=30)  # 10 days
        payments = self.ok(c)["payments"]
        self.assertEqual(payments["avg_days_to_pay"], "5.0")
        self.assertEqual(payments["payments_counted"], 2)

    def test_same_day_payment_is_zero_days(self):
        c = self.cust()
        invoice = self.inv(c, 10)
        self.pay(c, "50.00", invoice=invoice, days_ago=10)
        self.assertEqual(self.ok(c)["payments"]["avg_days_to_pay"], "0.0")

    def test_cash_invoice_payment_excluded(self):
        c = self.cust()
        cash = self.inv(c, 30, payment_type="cash")
        credit = self.inv(c, 30)
        self.pay(c, "118.00", invoice=cash, days_ago=0)  # 30 days, must be ignored
        self.pay(c, "100.00", invoice=credit, days_ago=20)  # 10 days
        payments = self.ok(c)["payments"]
        self.assertEqual(payments["avg_days_to_pay"], "10.0")
        self.assertEqual(payments["payments_counted"], 1)

    def test_on_account_payment_excluded(self):
        c = self.cust()
        invoice = self.inv(c, 30)
        self.pay(c, "50.00", invoice=None, days_ago=0)
        self.pay(c, "50.00", invoice=invoice, days_ago=20)  # 10 days
        payments = self.ok(c)["payments"]
        self.assertEqual(payments["avg_days_to_pay"], "10.0")
        self.assertEqual(payments["payments_counted"], 1)

    def test_only_unlinked_payments_gives_null(self):
        c = self.cust()
        self.inv(c, 30)
        self.pay(c, "50.00", invoice=None, days_ago=5)
        payments = self.ok(c)["payments"]
        self.assertIsNone(payments["avg_days_to_pay"])
        self.assertEqual(payments["payments_counted"], 0)

    def test_payment_on_another_customers_invoice_excluded(self):
        owner, payer = self.cust(), self.cust()
        theirs = self.inv(owner, 30)
        mine = self.inv(payer, 30)
        # Bypass the service guard to create the inconsistent row directly.
        with self.at(self.ago(0)):
            Payment.objects.create(customer=payer, invoice=theirs, amount=Decimal("50.00"))
        self.pay(payer, "50.00", invoice=mine, days_ago=20)  # 10 days
        payments = self.ok(payer)["payments"]
        self.assertEqual(payments["avg_days_to_pay"], "10.0")
        self.assertEqual(payments["payments_counted"], 1)
        # And the invoice owner has no payments of their own.
        self.assertEqual(self.ok(owner)["payments"]["payments_counted"], 0)

    def test_payment_older_than_365_days_excluded(self):
        c = self.cust()
        old = self.inv(c, 420)
        recent = self.inv(c, 30)
        self.pay(c, "100.00", invoice=old, days_ago=400)  # 20 days, outside the window
        self.pay(c, "100.00", invoice=recent, days_ago=10)  # 20 days
        payments = self.ok(c)["payments"]
        self.assertEqual(payments["payments_counted"], 1)
        self.assertEqual(payments["avg_days_to_pay"], "20.0")

    def test_old_payment_alone_gives_null(self):
        c = self.cust()
        old = self.inv(c, 420)
        self.pay(c, "100.00", invoice=old, days_ago=400)
        payments = self.ok(c)["payments"]
        self.assertIsNone(payments["avg_days_to_pay"])
        self.assertEqual(payments["payments_counted"], 0)

    def test_one_decimal_string(self):
        c = self.cust()
        a = self.inv(c, 60, qty=1)
        b = self.inv(c, 60, qty=2)  # 236
        self.pay(c, "100.00", invoice=a, days_ago=50)  # 10 days
        self.pay(c, "200.00", invoice=b, days_ago=40)  # 20 days
        payments = self.ok(c)["payments"]
        # (100*10 + 200*20) / 300 = 16.666 -> 16.7
        self.assertEqual(payments["avg_days_to_pay"], "16.7")


class MixTests(InsightsBase):
    def test_empty(self):
        mix = self.ok(self.cust())["mix"]
        self.assertEqual(mix["cash"], {"invoices": 0, "value": "0.00"})
        self.assertEqual(mix["credit"], {"invoices": 0, "value": "0.00"})
        self.assertIsNone(mix["credit_share_pct"])

    def test_counts_and_taxable_values(self):
        c = self.cust()
        self.inv(c, 10, qty=1, payment_type="cash")  # 100 taxable
        self.inv(c, 20, qty=2, payment_type="credit")  # 200
        self.inv(c, 30, qty=1, payment_type="credit")  # 100
        mix = self.ok(c)["mix"]
        self.assertEqual(mix["cash"], {"invoices": 1, "value": "100.00"})
        self.assertEqual(mix["credit"], {"invoices": 2, "value": "300.00"})
        # 300 / 400 * 100
        self.assertEqual(mix["credit_share_pct"], "75.0")

    def test_credit_notes_reduce_value_not_count(self):
        c = self.cust()
        self.inv(c, 10, qty=1, payment_type="cash")  # 100
        credit = self.inv(c, 20, qty=3, payment_type="credit")  # 300
        self.credit_note(credit, 1)  # -100 taxable
        mix = self.ok(c)["mix"]
        self.assertEqual(mix["credit"], {"invoices": 1, "value": "200.00"})
        self.assertEqual(mix["cash"], {"invoices": 1, "value": "100.00"})
        # 200 / 300 = 66.666 -> 66.7
        self.assertEqual(mix["credit_share_pct"], "66.7")

    def test_window_is_last_365_days(self):
        c = self.cust()
        self.inv(c, 364, qty=1, payment_type="credit")  # in
        self.inv(c, 365, qty=5, payment_type="credit")  # out
        self.inv(c, 500, qty=5, payment_type="cash")  # out
        mix = self.ok(c)["mix"]
        self.assertEqual(mix["credit"], {"invoices": 1, "value": "100.00"})
        self.assertEqual(mix["cash"], {"invoices": 0, "value": "0.00"})
        self.assertEqual(mix["credit_share_pct"], "100.0")

    def test_draft_and_cancelled_ignored(self):
        c = self.cust()
        self.inv(c, 10, payment_type="cash", state=Invoice.STATE_DRAFT)
        cancelled = self.inv(c, 10, payment_type="cash")
        from billing.services import cancel_invoice

        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="ci test")
        mix = self.ok(c)["mix"]
        self.assertEqual(mix["cash"], {"invoices": 0, "value": "0.00"})

    def test_share_null_when_total_value_zero(self):
        c = self.cust()
        self.credit_note(self.inv(c, 10, qty=1, payment_type="credit"), 1)  # net 0
        mix = self.ok(c)["mix"]
        self.assertEqual(mix["credit"], {"invoices": 1, "value": "0.00"})
        self.assertIsNone(mix["credit_share_pct"])

    def test_other_customers_not_mixed_in(self):
        a, b = self.cust(), self.cust()
        self.inv(a, 10, payment_type="cash")
        self.inv(b, 10, qty=9, payment_type="credit")
        mix = self.ok(a)["mix"]
        self.assertEqual(mix["credit"], {"invoices": 0, "value": "0.00"})
        self.assertEqual(mix["credit_share_pct"], "0.0")


class TrendTests(InsightsBase):
    def periods(self, body):
        return [p["period"] for p in body["trend"]]

    def test_twelve_months_oldest_first_zero_filled(self):
        body = self.ok(self.cust())
        self.assertEqual(len(body["trend"]), 12)
        expected = [
            "2025-07-01", "2025-08-01", "2025-09-01", "2025-10-01", "2025-11-01", "2025-12-01",
            "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01",
        ]
        self.assertEqual(self.periods(body), expected)
        for point in body["trend"]:
            self.assertEqual(point["value"], "0.00")

    def test_year_boundary(self):
        self.today = datetime.date(2026, 2, 10)
        body = self.ok(self.cust())
        self.assertEqual(self.periods(body)[0], "2025-03-01")
        self.assertEqual(self.periods(body)[-1], "2026-02-01")
        self.assertEqual(len(body["trend"]), 12)

    def test_values_by_month_of_invoice_date(self):
        c = self.cust()
        self.inv(c, 0, qty=2)  # 2026-06-15 -> June: 200
        self.inv(c, 10, qty=1)  # 2026-06-05 -> June: 100
        self.inv(c, 20, qty=3)  # 2026-05-26 -> May: 300
        self.inv(c, 150, qty=1)  # 2026-01-16 -> January: 100
        by_period = {p["period"]: p["value"] for p in self.ok(c)["trend"]}
        self.assertEqual(by_period["2026-06-01"], "300.00")
        self.assertEqual(by_period["2026-05-01"], "300.00")
        self.assertEqual(by_period["2026-01-01"], "100.00")
        self.assertEqual(by_period["2026-03-01"], "0.00")

    def test_credit_note_subtracted_in_original_invoice_month(self):
        c = self.cust()
        invoice = self.inv(c, 150, qty=3)  # January 2026: 300
        self.credit_note(invoice, 1)  # raised "today" (June), reduces January by 100
        by_period = {p["period"]: p["value"] for p in self.ok(c)["trend"]}
        self.assertEqual(by_period["2026-01-01"], "200.00")
        self.assertEqual(by_period["2026-06-01"], "0.00")

    def test_invoices_older_than_window_not_shown(self):
        c = self.cust()
        self.inv(c, 400, qty=5)  # 2025-05 -> before the 12 month window
        self.assertTrue(all(p["value"] == "0.00" for p in self.ok(c)["trend"]))

    def test_draft_ignored_and_other_customers_excluded(self):
        a, b = self.cust(), self.cust()
        self.inv(a, 5, state=Invoice.STATE_DRAFT)
        self.inv(b, 5, qty=7)
        self.assertTrue(all(p["value"] == "0.00" for p in self.ok(a)["trend"]))


class RfmTests(InsightsBase):
    def test_scored_customer_has_rfm_without_customer_key(self):
        c = self.cust()
        self.inv(c, 20)
        self.inv(c, 5)
        rfm = self.ok(c)["rfm"]
        self.assertIsInstance(rfm, dict)
        self.assertNotIn("customer", rfm)
        for key in ("last_purchase", "recency_days", "frequency", "monetary", "r", "f", "m", "segment"):
            self.assertIn(key, rfm)
        self.assertEqual(rfm["last_purchase"], self.ago(5).isoformat())
        self.assertEqual(rfm["recency_days"], 5)
        self.assertEqual(rfm["frequency"], 2)
        self.assertEqual(rfm["monetary"], "200.00")
        self.assertIn(rfm["segment"], {"champion", "regular", "at_risk", "occasional", "dormant"})
        for score in ("r", "f", "m"):
            self.assertIn(rfm[score], range(1, 6))

    def test_lone_customer_scores_three_each(self):
        c = self.cust()
        self.inv(c, 5)
        rfm = self.ok(c)["rfm"]
        self.assertEqual((rfm["r"], rfm["f"], rfm["m"]), (3, 3, 3))
        self.assertEqual(rfm["segment"], "regular")

    def test_dormant_customer_segment(self):
        c = self.cust()
        self.inv(c, 200)
        self.assertEqual(self.ok(c)["rfm"]["segment"], "dormant")

    def test_archived_customer_rfm_null(self):
        c = self.cust()
        self.inv(c, 5)
        Customer.objects.filter(pk=c.pk).update(is_active=False)
        self.assertIsNone(self.ok(c)["rfm"])

    def test_never_purchased_customer_rfm_null(self):
        self.assertIsNone(self.ok(self.cust())["rfm"])

    def test_draft_only_customer_rfm_null(self):
        c = self.cust()
        self.inv(c, 5, state=Invoice.STATE_DRAFT)
        self.assertIsNone(self.ok(c)["rfm"])


class AtRiskTests(InsightsBase):
    # today = 2026-06-15; recent_from = today - 55; baseline = [recent_from - 182, recent_from - 1]
    # i.e. recent covers 0..55 days ago, baseline covers 56..237 days ago.

    def test_not_scored_customer(self):
        risk = self.ok(self.cust())["at_risk"]
        self.assertEqual(risk["status"], "not_scored")
        self.assertIsNone(risk["order_drop_pct"])
        self.assertIsNone(risk["value_drop_pct"])
        self.assertEqual(risk["reasons"], [])

    def test_archived_customer_not_scored(self):
        c = self.cust()
        for days in (150, 140, 130, 120):
            self.inv(c, days)
        Customer.objects.filter(pk=c.pk).update(is_active=False)
        risk = self.ok(c)["at_risk"]
        self.assertEqual(risk["status"], "not_scored")
        self.assertIsNone(risk["order_drop_pct"])
        self.assertEqual(risk["reasons"], [])

    def test_new_customer_building_baseline(self):
        c = self.cust()
        self.inv(c, 10)
        risk = self.ok(c)["at_risk"]
        self.assertEqual(risk["status"], "building_baseline")
        self.assertIsNone(risk["order_drop_pct"])
        self.assertIsNone(risk["value_drop_pct"])
        self.assertEqual(risk["reasons"], [])

    def test_old_customer_with_too_few_baseline_orders_builds_baseline(self):
        c = self.cust()
        self.inv(c, 150)
        self.inv(c, 140)  # only 2 baseline orders
        self.assertEqual(self.ok(c)["at_risk"]["status"], "building_baseline")

    def test_at_risk_with_reasons(self):
        c = self.cust()
        for days in (150, 140, 130, 120):  # 4 baseline orders, none recent
            self.inv(c, days)
        risk = self.ok(c)["at_risk"]
        self.assertEqual(risk["status"], "at_risk")
        self.assertEqual(risk["reasons"], ["orders", "value"])
        self.assertEqual(risk["order_drop_pct"], "100.0")
        self.assertEqual(risk["value_drop_pct"], "100.0")

    def test_ok_when_recent_rate_holds(self):
        c = self.cust()
        for days in (150, 140, 130, 120):  # baseline: 4 orders over ~13.6 weeks
            self.inv(c, days)
        for days in (40, 20, 5):  # recent: 3 orders over 8 weeks
            self.inv(c, days)
        risk = self.ok(c)["at_risk"]
        self.assertEqual(risk["status"], "ok")
        self.assertEqual(risk["reasons"], [])
        self.assertIsNotNone(risk["order_drop_pct"])
        self.assertIsNotNone(risk["value_drop_pct"])


class QueryCountTests(InsightsBase):
    def count_queries(self, customer):
        with CaptureQueriesContext(connection) as ctx:
            self.ok(customer)
        return len(ctx)

    def test_query_count_independent_of_invoice_count(self):
        small, large = self.cust(), self.cust()
        for days in (30, 20):
            self.inv(small, days)
        for days in (80, 70, 60, 50, 40, 30, 20, 10):
            self.inv(large, days, payment_type="credit")
        self.ok(small)  # warm-up (content types, caches)
        n_small = self.count_queries(small)
        n_large = self.count_queries(large)
        self.assertEqual(n_small, n_large)
