"""Contract tests for GET /api/analytics/customers/at-risk/ (see analytics/API.md, Phase 2).

TODAY is fixed. With the default recent_weeks=8:
    recent_from = TODAY - 55 = 2026-10-23, recent = [2026-10-23, 2026-12-17],
    baseline    = [recent_from - 182, recent_from - 1] = [2026-04-24, 2026-10-22].
Fixtures are dated by offset from RF (recent_from). Sales use a 0% tax rate so the taxable
"value" equals the rate charged.
"""

import datetime
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, Invoice
from billing.services import create_invoice
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

URL = "/api/analytics/customers/at-risk/"
TODAY = datetime.date(2026, 12, 17)
RF = TODAY - datetime.timedelta(days=55)  # recent_from for recent_weeks=8


def rf(offset):
    return RF + datetime.timedelta(days=offset)


class AtRiskBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(username="ar-admin", password="StrongPass123!", role="admin")
        cls.staff = User.objects.create_user(username="ar-staff", password="StrongPass123!", role="staff")
        cls.setup_shop()

    @classmethod
    def setup_shop(cls):
        BusinessProfile.objects.create(
            business_name="AtRisk Business",
            gstin="27ATRISK1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax0, _ = TaxRate.objects.get_or_create(name="GST 0%", defaults={"rate": Decimal("0.00")})
        supplier = Supplier.objects.create(
            name="AR Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.product = Product.objects.create(
            name="AR Product",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("10.00"),
            cost_price=Decimal("0"),
            tax=cls.tax0,
            current_stock=0,
        )
        create_purchase(
            supplier=supplier,
            warehouse=get_default_warehouse(),
            invoice_date=datetime.date(2024, 1, 1),
            line_items=[{"product": cls.product, "quantity": Decimal("100000"), "rate": Decimal("1.00")}],
            created_by=cls.admin,
            post=True,
        )

    def setUp(self):
        self.client.force_authenticate(self.admin)

    # ---- fixtures (usable from setUpTestData and from tests) ---------------------------
    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    @classmethod
    def customer(cls, name, **kw):
        return Customer.objects.create(name=name, state_code="27", credit_limit=Decimal("10000000"), **kw)

    @classmethod
    def sale(cls, customer, day, amount=100, state=Invoice.STATE_POSTED):
        with cls.at(day):
            return create_invoice(
                customer=customer,
                created_by=cls.admin,
                payment_type="cash",
                state=state,
                line_items=[
                    {
                        "product": cls.product,
                        "quantity": Decimal("1"),
                        "rate_charged": Decimal(str(amount)),
                        "tax_rate": Decimal("0.00"),
                    }
                ],
            )

    @classmethod
    def std_baseline(cls, customer, amount=100):
        """13 orders from rf(-182) every 14 days (last at rf(-14)): 26.0 weeks, 0.5 orders/week."""
        for i in range(13):
            cls.sale(customer, rf(-182 + 14 * i), amount)

    @classmethod
    def recent(cls, customer, n, amount):
        """n orders inside the recent window, spaced 5 days apart starting at rf(0)."""
        for i in range(n):
            cls.sale(customer, rf(5 * i), amount)

    def get(self, **params):
        with self.at(TODAY):
            return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()

    @staticmethod
    def names(body):
        return [r["customer"]["name"] for r in body["rows"]]


class PermissionTests(AtRiskBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get()
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("rows", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get().status_code, 200)


class EnvelopeTests(AtRiskBase):
    def test_empty_shop(self):
        body = self.ok()
        self.assertEqual(body["as_of"], "2026-12-17")
        self.assertEqual(body["recent_weeks"], 8)
        self.assertEqual(body["drop_pct"], 50)
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["counts"], {"at_risk": 0, "ok": 0, "building_baseline": 0})
        self.assertIs(body["enough_data"], False)

    def test_default_windows(self):
        body = self.ok()
        self.assertEqual(body["recent"], {"from": "2026-10-23", "to": "2026-12-17"})
        self.assertEqual(body["baseline"], {"from": "2026-04-24", "to": "2026-10-22"})

    def test_windows_follow_recent_weeks(self):
        body = self.ok(recent_weeks=4)
        self.assertEqual(body["recent_weeks"], 4)
        self.assertEqual(body["recent"], {"from": "2026-11-20", "to": "2026-12-17"})
        self.assertEqual(body["baseline"], {"from": "2026-05-22", "to": "2026-11-19"})
        body = self.ok(recent_weeks=26)
        recent_from = TODAY - datetime.timedelta(days=7 * 26 - 1)
        self.assertEqual(body["recent"], {"from": recent_from.isoformat(), "to": "2026-12-17"})
        self.assertEqual(
            body["baseline"],
            {
                "from": (recent_from - datetime.timedelta(days=182)).isoformat(),
                "to": (recent_from - datetime.timedelta(days=1)).isoformat(),
            },
        )

    def test_drop_pct_echoed(self):
        self.assertEqual(self.ok(drop_pct=75)["drop_pct"], 75)


class World(AtRiskBase):
    """A shop with 26 weeks of baseline for several customers (13 orders each).

    Baseline for all of them: 26.0 weeks, 0.50 orders/week, value/week 50.00 (Both: 100.00).
    Recent window is 8 weeks.

    OrdersOnly  recent 2 x 1000 -> orders/wk 0.25 (drop 50.0, exactly the threshold); value/wk 250 (-400.0)
    ValueOnly   recent 7 x 10   -> orders/wk 0.875 (-75.0); value/wk 8.75 (drop 82.5)
    Both        baseline 200/order; recent 1 x 200 on rf+10 -> both drops 75.0
    ExactValue  recent 4 x 50   -> orders drop 0.0; value/wk 25.00 (drop exactly 50.0)
    Below       recent 3 x 100  -> 25.0 / 25.0 -> ok
    Growth      recent 6 x 100  -> -50.0 / -50.0 -> ok
    Building    first order rf-30 -> building_baseline
    Archived    would be at_risk but is_active=False; walk-in sales and a draft-only customer are ignored.
    """

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        for name, recent_n, recent_amt, base_amt in [
            ("OrdersOnly", 2, 1000, 100),
            ("ValueOnly", 7, 10, 100),
            ("ExactValue", 4, 50, 100),
            ("Below", 3, 100, 100),
            ("Growth", 6, 100, 100),
        ]:
            c = cls.customer(name)
            cls.std_baseline(c, base_amt)
            cls.recent(c, recent_n, recent_amt)
        both = cls.customer("Both")
        cls.std_baseline(both, 200)
        cls.sale(both, rf(10), 200)

        building = cls.customer("Building")
        for off in (-30, -20, -10):
            cls.sale(building, rf(off))

        archived = cls.customer("Archived")
        for off in (-100, -90, -84):
            cls.sale(archived, rf(off))
        archived.is_active = False
        archived.save(update_fields=["is_active"])

        draft_only = cls.customer("Draft Only")
        cls.sale(draft_only, rf(-100), state=Invoice.STATE_DRAFT)

        with cls.at(rf(-50)):
            create_invoice(
                customer=None,
                created_by=cls.admin,
                payment_type="cash",
                line_items=[
                    {
                        "product": cls.product,
                        "quantity": Decimal("1"),
                        "rate_charged": Decimal("99999"),
                        "tax_rate": Decimal("0.00"),
                    }
                ],
            )


class StatusTests(World):
    def row(self, body, name):
        return {r["customer"]["name"]: r for r in body["rows"]}[name]

    def test_rows_only_at_risk_sorted_by_baseline_value_per_week_then_name(self):
        body = self.ok()
        # Both has 100.00/wk; the other three tie at 50.00/wk -> name ascending.
        self.assertEqual(self.names(body), ["Both", "ExactValue", "OrdersOnly", "ValueOnly"])

    def test_counts_and_exclusions(self):
        body = self.ok()
        # at_risk: Both, ExactValue, OrdersOnly, ValueOnly ; ok: Below, Growth ; building: Building.
        self.assertEqual(body["counts"], {"at_risk": 4, "ok": 2, "building_baseline": 1})
        self.assertNotIn("Archived", self.names(body))
        self.assertNotIn("Draft Only", self.names(body))

    def test_enough_data_true_with_old_shop_history(self):
        self.assertIs(self.ok()["enough_data"], True)

    def test_at_risk_by_orders_only_exactly_at_threshold(self):
        r = self.row(self.ok(), "OrdersOnly")
        self.assertEqual(r["reasons"], ["orders"])
        self.assertEqual(r["order_drop_pct"], "50.0")  # >= threshold counts
        self.assertEqual(r["value_drop_pct"], "-400.0")  # growth is negative
        self.assertEqual(r["baseline"]["orders_per_week"], "0.50")
        self.assertEqual(r["recent"]["orders"], 2)
        self.assertEqual(r["recent"]["orders_per_week"], "0.25")
        self.assertEqual(r["recent"]["value_per_week"], "250.00")

    def test_at_risk_by_value_only(self):
        r = self.row(self.ok(), "ValueOnly")
        self.assertEqual(r["reasons"], ["value"])
        self.assertEqual(r["order_drop_pct"], "-75.0")
        self.assertEqual(r["value_drop_pct"], "82.5")
        self.assertEqual(r["recent"]["orders"], 7)
        self.assertEqual(r["recent"]["orders_per_week"], "0.88")  # 0.875 rounds half-up
        self.assertEqual(r["recent"]["value_per_week"], "8.75")

    def test_at_risk_by_value_only_exactly_at_threshold(self):
        r = self.row(self.ok(), "ExactValue")
        self.assertEqual(r["reasons"], ["value"])
        self.assertEqual(r["order_drop_pct"], "0.0")
        self.assertEqual(r["value_drop_pct"], "50.0")

    def test_at_risk_by_both_reasons_in_order(self):
        r = self.row(self.ok(), "Both")
        self.assertEqual(r["reasons"], ["orders", "value"])
        self.assertEqual(r["order_drop_pct"], "75.0")
        self.assertEqual(r["value_drop_pct"], "75.0")
        self.assertEqual(r["recent"], {"orders": 1, "orders_per_week": "0.13", "value_per_week": "25.00"})

    def test_row_shape_and_baseline_figures(self):
        r = self.row(self.ok(), "Both")
        self.assertEqual(set(r), {
            "customer", "last_purchase", "days_since_last", "baseline", "recent",
            "order_drop_pct", "value_drop_pct", "reasons",
        })
        self.assertEqual(r["customer"]["name"], "Both")
        self.assertIsInstance(r["customer"]["id"], int)
        self.assertEqual(r["last_purchase"], rf(10).isoformat())
        self.assertEqual(r["days_since_last"], 45)
        self.assertEqual(
            r["baseline"],
            {"weeks": "26.0", "orders": 13, "orders_per_week": "0.50", "value_per_week": "100.00"},
        )

    def test_drops_below_threshold_are_ok_and_absent_from_rows(self):
        body = self.ok()
        self.assertNotIn("Below", self.names(body))
        self.assertNotIn("Growth", self.names(body))

    def test_drop_pct_changes_classification(self):
        # Below drops 25.0 / 25.0: at_risk once the threshold is 20.
        body = self.ok(drop_pct=20)
        self.assertIn("Below", self.names(body))
        self.assertNotIn("Growth", self.names(body))  # -50.0 growth
        below = self.row(body, "Below")
        self.assertEqual(below["order_drop_pct"], "25.0")
        self.assertEqual(below["value_drop_pct"], "25.0")
        self.assertEqual(below["reasons"], ["orders", "value"])
        # At 85 the biggest drop (82.5) no longer qualifies.
        body = self.ok(drop_pct=85)
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["counts"], {"at_risk": 0, "ok": 6, "building_baseline": 1})

    def test_threshold_is_inclusive_at_drop_pct_50_and_90_bounds(self):
        self.assertEqual(self.get(drop_pct=10).status_code, 200)
        self.assertEqual(self.get(drop_pct=90).status_code, 200)
        # drop_pct=82 vs 83 around ValueOnly's 82.5
        self.assertIn("ValueOnly", self.names(self.ok(drop_pct=82)))
        self.assertNotIn("ValueOnly", self.names(self.ok(drop_pct=83)))

    def test_recent_weeks_changes_windows(self):
        # With 4 recent weeks (recent_from = today-27 = rf+28), every fixture customer's
        # recent orders mostly fall into the baseline instead; the call must still succeed
        # and report consistent counts.
        body = self.ok(recent_weeks=4)
        self.assertEqual(sum(body["counts"].values()), 7)
        self.assertEqual(body["counts"]["at_risk"], len(body["rows"]))


class WorldBoundaryTests(AtRiskBase):
    """Window edges: recent_from itself is recent; recent_from-1 and recent_from-182 are baseline;
    recent_from-183 is outside the baseline (but is still the customer's first order)."""

    def test_window_edges(self):
        c = self.customer("Edges")
        self.std_baseline(c)  # 13 baseline orders
        self.sale(c, rf(-183))  # before the baseline window
        self.sale(c, rf(-1))  # last baseline day
        self.sale(c, rf(0))  # first recent day
        self.sale(c, TODAY)  # last recent day
        row = self.ok()["rows"]
        # recent: 2 orders of 100 over 8 weeks = .25/wk vs baseline 14/26 -> far lower: at risk.
        (r,) = row
        self.assertEqual(r["baseline"]["orders"], 14)
        self.assertEqual(r["recent"]["orders"], 2)
        self.assertEqual(r["baseline"]["weeks"], "26.0")
        self.assertEqual(r["last_purchase"], "2026-12-17")
        self.assertEqual(r["days_since_last"], 0)


class BuildingBaselineTests(AtRiskBase):
    def test_first_purchase_84_days_before_recent_from_is_eligible(self):
        c = self.customer("Eligible84")
        for off in (-84, -60, -30):
            self.sale(c, rf(off))
        body = self.ok()
        self.assertEqual(self.names(body), ["Eligible84"])
        (r,) = body["rows"]
        self.assertEqual(r["baseline"]["weeks"], "12.0")
        self.assertEqual(r["baseline"]["orders"], 3)
        self.assertEqual(r["reasons"], ["orders", "value"])
        self.assertEqual(r["order_drop_pct"], "100.0")
        self.assertEqual(body["counts"], {"at_risk": 1, "ok": 0, "building_baseline": 0})

    def test_first_purchase_83_days_before_recent_from_is_building(self):
        c = self.customer("Building83")
        for off in (-83, -60, -30):
            self.sale(c, rf(off))
        body = self.ok()
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["counts"], {"at_risk": 0, "ok": 0, "building_baseline": 1})

    def test_fewer_than_three_baseline_orders_is_building(self):
        two = self.customer("TwoOrders")
        for off in (-150, -100):
            self.sale(two, rf(off))
        three = self.customer("ThreeOrders")
        for off in (-150, -100, -90):
            self.sale(three, rf(off))
        body = self.ok()
        self.assertEqual(self.names(body), ["ThreeOrders"])
        self.assertEqual(body["counts"], {"at_risk": 1, "ok": 0, "building_baseline": 1})

    def test_recent_orders_do_not_count_toward_the_three(self):
        c = self.customer("TwoPlusRecent")
        for off in (-150, -100):
            self.sale(c, rf(off))
        for off in (0, 5, 10, 15, 20):
            self.sale(c, rf(off))
        body = self.ok()
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["counts"], {"at_risk": 0, "ok": 0, "building_baseline": 1})

    def test_baseline_orders_before_baseline_window_do_not_count(self):
        c = self.customer("OldOrders")
        for off in (-200, -190, -185):  # all before rf-182
            self.sale(c, rf(off))
        self.sale(c, rf(-100))
        body = self.ok()
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["counts"]["building_baseline"], 1)


class MidBaselineStartTests(AtRiskBase):
    def test_rates_use_the_customers_own_weeks(self):
        c = self.customer("MidStart")
        for off in (-91, -70, -49, -28):
            self.sale(c, rf(off))
        self.sale(c, rf(10))  # one recent order
        body = self.ok()
        (r,) = body["rows"]
        # first = rf-91 -> 13.0 weeks, 4 orders: 0.31/wk, 30.77/wk; recent .125/wk and 12.5/wk.
        self.assertEqual(r["baseline"]["weeks"], "13.0")
        self.assertEqual(r["baseline"]["orders"], 4)
        self.assertEqual(r["baseline"]["orders_per_week"], "0.31")
        self.assertEqual(r["baseline"]["value_per_week"], "30.77")
        self.assertEqual(r["order_drop_pct"], "59.4")  # 59.375 half-up
        self.assertEqual(r["value_drop_pct"], "59.4")
        self.assertEqual(r["reasons"], ["orders", "value"])

    def test_would_be_ok_if_measured_over_26_weeks(self):
        # Over a full 26 weeks, 4 baseline orders = .154/wk and 1 recent = .125/wk (drop 18.75),
        # so the customer is only at risk because rates use their own 13 weeks.
        c = self.customer("MidStart2")
        for off in (-91, -70, -49, -28):
            self.sale(c, rf(off))
        self.sale(c, rf(10))
        self.assertEqual(self.names(self.ok(drop_pct=60)), [])
        self.assertEqual(self.names(self.ok(drop_pct=59)), ["MidStart2"])


class EnoughDataTests(AtRiskBase):
    def test_true_when_earliest_invoice_is_84_days_before_recent_from(self):
        self.sale(self.customer("Early"), rf(-84))
        self.assertIs(self.ok()["enough_data"], True)

    def test_false_when_earliest_invoice_is_83_days_before_recent_from(self):
        self.sale(self.customer("Recent Shop"), rf(-83))
        self.assertIs(self.ok()["enough_data"], False)

    def test_earliest_is_over_posted_invoices_only(self):
        c = self.customer("Drafty")
        self.sale(c, rf(-200), state=Invoice.STATE_DRAFT)
        self.sale(c, rf(-83))
        self.assertIs(self.ok()["enough_data"], False)

    def test_earliest_considers_any_customer_including_walk_in(self):
        self.sale(self.customer("Newbie"), rf(-10))
        with self.at(rf(-120)):
            create_invoice(
                customer=None,
                created_by=self.admin,
                payment_type="cash",
                line_items=[
                    {
                        "product": self.product,
                        "quantity": Decimal("1"),
                        "rate_charged": Decimal("10"),
                        "tax_rate": Decimal("0.00"),
                    }
                ],
            )
        self.assertIs(self.ok()["enough_data"], True)


class ParamTests(AtRiskBase):
    def assert_400(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIsInstance(response.json()["detail"], str)

    def test_defaults(self):
        body = self.ok()
        self.assertEqual((body["recent_weeks"], body["drop_pct"]), (8, 50))

    def test_recent_weeks_bounds(self):
        for ok_value in (4, 26):
            self.assertEqual(self.get(recent_weeks=ok_value).status_code, 200)
        for bad in ("3", "27", "", "x", "0", "-1", "8.5"):
            self.assert_400(recent_weeks=bad)

    def test_drop_pct_bounds(self):
        for ok_value in (10, 90):
            self.assertEqual(self.get(drop_pct=ok_value).status_code, 200)
        for bad in ("9", "91", "", "x", "0", "-5", "50.5"):
            self.assert_400(drop_pct=bad)


class QueryCountTests(AtRiskBase):
    def test_query_count_is_constant_in_number_of_customers(self):
        for i in range(2):
            c = self.customer(f"Few {i}")
            self.std_baseline(c)
        with CaptureQueriesContext(connection) as ctx:
            self.ok()
        baseline = len(ctx)
        for i in range(6):
            c = self.customer(f"More {i}")
            self.std_baseline(c)
            self.recent(c, 1, 100)
        with self.assertNumQueries(baseline):
            body = self.ok()
        self.assertEqual(sum(body["counts"].values()), 8)
