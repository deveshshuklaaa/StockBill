"""Contract tests for GET /api/analytics/top-movers/ (see analytics/API.md)."""

import datetime
import re
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, Invoice
from billing.services import cancel_invoice, create_credit_note, create_invoice
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate, Warehouse
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

URL = "/api/analytics/top-movers/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
QTY_RE = re.compile(r"^-?\d+\.\d{3}$")
PCT_RE = re.compile(r"^-?\d+\.\d$")

RANGE = {"from": "2026-03-01", "to": "2026-03-31"}
D1, D2, D3, D4, D5 = (datetime.date(2026, 3, d) for d in (2, 3, 4, 5, 6))


def D(value):
    return Decimal(str(value))


class MoversBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="tm-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="tm-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="Movers Business",
            gstin="27MOVER1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax, _ = TaxRate.objects.get_or_create(
            name="GST 18%", defaults={"rate": Decimal("18.00")}
        )
        cls.warehouse = get_default_warehouse()
        cls.warehouse2 = Warehouse.objects.create(name="Second Store", code="SEC")
        cls.supplier = Supplier.objects.create(
            name="Movers Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.customer = Customer.objects.create(
            name="Movers Customer", state_code="27", credit_limit=Decimal("10000000")
        )

    @classmethod
    def make_product(cls, name, cost):
        product = Product.objects.create(
            name=name,
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("10.00"),
            cost_price=Decimal("0"),
            tax=cls.tax,
            current_stock=0,
        )
        for wh in (cls.warehouse, cls.warehouse2):
            create_purchase(
                supplier=cls.supplier,
                warehouse=wh,
                invoice_date=datetime.date(2025, 1, 1),
                line_items=[{"product": product, "quantity": Decimal("5000"), "rate": Decimal(str(cost))}],
                created_by=cls.admin,
                post=True,
            )
        return product

    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def sale(self, on, product, qty, rate, warehouse=None, state=Invoice.STATE_POSTED):
        with self.at(on):
            return create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                state=state,
                source_warehouse=warehouse,
                line_items=[
                    {
                        "product": product,
                        "quantity": Decimal(str(qty)),
                        "rate_charged": Decimal(str(rate)),
                        "tax_rate": Decimal("18.00"),
                    }
                ],
            )

    def credit(self, invoice, qty):
        line = invoice.line_items.get()
        return create_credit_note(
            original_invoice=invoice,
            reason="movers test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": line.product, "quantity": Decimal(str(qty))}
            ],
        )

    def get(self, **params):
        return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()

    def names(self, body):
        return [r["product"]["name"] for r in body["rows"]]

    def setUp(self):
        self.client.force_authenticate(self.admin)


class MoversData(MoversBase):
    """Prod A (cost 6): 50 @ 10 -> rev 500, cogs 300, margin 200   (3/2)
    Prod B (cost 6): 30 @ 10 -> rev 300, cogs 180, margin 120   (3/3)
    Prod C (cost 6): 10 @ 10 -> rev 100, cogs 60,  margin 40    (3/4)
    Prod D (cost 12): 10 @ 10 -> rev 100, cogs 120, margin -20  (3/5)
    Prod E (cost 6): 5 @ 10, fully credited -> rev 0, qty 0, margin 0 (3/6)
    """

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.a = cls.make_product("Prod A", "6.00")
        cls.b = cls.make_product("Prod B", "6.00")
        cls.c = cls.make_product("Prod C", "6.00")
        cls.d = cls.make_product("Prod D", "12.00")
        cls.e = cls.make_product("Prod E", "6.00")

    def setUp(self):
        super().setUp()
        self.sale(D1, self.a, 50, "10.00")
        self.sale(D2, self.b, 30, "10.00")
        self.sale(D3, self.c, 10, "10.00")
        self.sale(D4, self.d, 10, "10.00")
        self.credit(self.sale(D5, self.e, 5, "10.00"), 5)


class PermissionTests(MoversBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL, RANGE).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get(**RANGE)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("rows", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get(**RANGE).status_code, 200)


class RevenueMetricTests(MoversData):
    def test_envelope_defaults(self):
        body = self.ok(**RANGE)
        self.assertEqual(body["from"], "2026-03-01")
        self.assertEqual(body["to"], "2026-03-31")
        self.assertEqual(body["metric"], "revenue")
        self.assertEqual(body["limit"], 20)
        self.assertIsNone(body["warehouse"])

    def test_rank_order_and_tie_break_by_name(self):
        body = self.ok(**RANGE)
        # C and D tie at 100.00 -> name ascending; E (value 0) comes last.
        self.assertEqual(self.names(body), ["Prod A", "Prod B", "Prod C", "Prod D", "Prod E"])
        self.assertEqual([r["rank"] for r in body["rows"]], [1, 2, 3, 4, 5])

    def test_row_values_and_formats(self):
        rows = {r["product"]["name"]: r for r in self.ok(**RANGE)["rows"]}
        a = rows["Prod A"]
        self.assertEqual(a["product"], {"id": self.a.pk, "name": "Prod A"})
        self.assertEqual(a["value"], "500.00")
        self.assertEqual(a["revenue"], "500.00")
        self.assertEqual(a["qty"], "50.000")
        self.assertEqual(a["margin"], "200.00")
        self.assertEqual(rows["Prod D"]["margin"], "-20.00")
        for r in rows.values():
            self.assertRegex(r["revenue"], MONEY_RE)
            self.assertRegex(r["margin"], MONEY_RE)
            self.assertRegex(r["qty"], QTY_RE)

    def test_share_and_cumulative_math(self):
        rows = self.ok(**RANGE)["rows"]
        self.assertEqual([r["share_pct"] for r in rows[:4]], ["50.0", "30.0", "10.0", "10.0"])
        self.assertEqual([r["cumulative_pct"] for r in rows[:4]], ["50.0", "80.0", "90.0", "100.0"])
        for r in rows[:4]:
            self.assertRegex(r["share_pct"], PCT_RE)
            self.assertRegex(r["cumulative_pct"], PCT_RE)

    def test_total_and_pareto(self):
        body = self.ok(**RANGE)
        self.assertEqual(body["total"], "1000.00")
        # cumulative reaches 80% at exactly the 2nd product
        self.assertEqual(body["pareto"], {"items_for_80pct": 2, "total_items": 4})

    def test_fully_credited_product_has_null_share_and_comes_last(self):
        rows = self.ok(**RANGE)["rows"]
        last = rows[-1]
        self.assertEqual(last["product"]["name"], "Prod E")
        self.assertEqual(last["value"], "0.00")
        self.assertEqual(last["revenue"], "0.00")
        self.assertEqual(last["qty"], "0.000")
        self.assertIsNone(last["share_pct"])
        self.assertIsNone(last["cumulative_pct"])

    def test_credit_note_lowers_value_and_reorders(self):
        # Credit 45 of Prod A's 50 -> rev 50; now below B, C, D.
        from billing.models import InvoiceLineItem

        inv = InvoiceLineItem.objects.get(product=self.a).invoice
        self.credit(inv, 45)
        body = self.ok(**RANGE)
        self.assertEqual(self.names(body)[:5], ["Prod B", "Prod C", "Prod D", "Prod A", "Prod E"])
        self.assertEqual(body["rows"][3]["revenue"], "50.00")
        self.assertEqual(body["total"], "550.00")

    def test_draft_and_cancelled_excluded(self):
        self.sale(D1, self.c, 100, "10.00", state=Invoice.STATE_DRAFT)
        cancelled = self.sale(D1, self.c, 100, "10.00")
        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="movers test")
        body = self.ok(**RANGE)
        self.assertEqual(self.names(body), ["Prod A", "Prod B", "Prod C", "Prod D", "Prod E"])
        self.assertEqual(body["total"], "1000.00")

    def test_inclusive_date_boundaries(self):
        body = self.ok(**{"from": "2026-03-03", "to": "2026-03-04"})
        self.assertEqual(self.names(body), ["Prod B", "Prod C"])
        body = self.ok(**{"from": "2026-03-05", "to": "2026-03-05"})
        self.assertEqual(self.names(body), ["Prod D"])


class OtherMetricTests(MoversData):
    def test_metric_qty(self):
        body = self.ok(metric="qty", **RANGE)
        self.assertEqual(body["metric"], "qty")
        self.assertEqual(self.names(body), ["Prod A", "Prod B", "Prod C", "Prod D", "Prod E"])
        self.assertEqual(D(body["rows"][0]["value"]), Decimal("50"))
        self.assertEqual(D(body["total"]), Decimal("100"))
        self.assertEqual([r["share_pct"] for r in body["rows"][:4]], ["50.0", "30.0", "10.0", "10.0"])
        self.assertIsNone(body["rows"][4]["share_pct"])
        self.assertEqual(body["pareto"], {"items_for_80pct": 2, "total_items": 4})

    def test_metric_margin_negative_and_zero_after_positives(self):
        body = self.ok(metric="margin", **RANGE)
        self.assertEqual(body["metric"], "margin")
        # Positives A 200, B 120, C 40; then E (0), D (-20).
        self.assertEqual(self.names(body), ["Prod A", "Prod B", "Prod C", "Prod E", "Prod D"])
        rows = body["rows"]
        self.assertEqual(D(rows[0]["value"]), Decimal("200"))
        self.assertEqual([r["share_pct"] for r in rows[:3]], ["55.6", "33.3", "11.1"])
        self.assertEqual([r["cumulative_pct"] for r in rows[:3]], ["55.6", "88.9", "100.0"])
        for r in rows[3:]:
            self.assertIsNone(r["share_pct"])
            self.assertIsNone(r["cumulative_pct"])
        self.assertEqual(D(rows[4]["value"]), Decimal("-20"))
        self.assertEqual(body["pareto"], {"items_for_80pct": 2, "total_items": 3})
        self.assertIs(body["enough_data"], True)


class LimitTests(MoversData):
    def test_limit_truncates_rows(self):
        body = self.ok(limit=2, **RANGE)
        self.assertEqual(body["limit"], 2)
        self.assertEqual(self.names(body), ["Prod A", "Prod B"])

    def test_limit_does_not_change_shares_or_pareto(self):
        body = self.ok(limit=1, **RANGE)
        self.assertEqual(self.names(body), ["Prod A"])
        self.assertEqual(body["rows"][0]["share_pct"], "50.0")  # over all 4 positives
        self.assertEqual(body["pareto"], {"items_for_80pct": 2, "total_items": 4})
        self.assertEqual(body["total"], "1000.00")

    def test_limit_includes_non_positive_only_if_room(self):
        self.assertNotIn("Prod E", self.names(self.ok(limit=4, **RANGE)))
        self.assertIn("Prod E", self.names(self.ok(limit=5, **RANGE)))
        self.assertEqual(
            self.names(self.ok(limit=4, metric="margin", **RANGE)),
            ["Prod A", "Prod B", "Prod C", "Prod E"],
        )

    def test_limit_boundaries_1_and_100_ok(self):
        self.assertEqual(len(self.ok(limit=1, **RANGE)["rows"]), 1)
        self.assertEqual(self.ok(limit=100, **RANGE)["limit"], 100)


class EnoughDataTests(MoversData):
    def test_needs_three_positive_products(self):
        self.assertIs(self.ok(**{"from": "2026-03-02", "to": "2026-03-03"})["enough_data"], False)
        self.assertIs(self.ok(**{"from": "2026-03-02", "to": "2026-03-04"})["enough_data"], True)
        self.assertIs(self.ok(**RANGE)["enough_data"], True)

    def test_zero_value_products_do_not_count(self):
        # A, B positive; E has value 0.
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-06", "metric": "margin"})
        self.assertIs(body["enough_data"], True)  # A, B, C
        body = self.ok(**{"from": "2026-03-05", "to": "2026-03-06", "metric": "margin"})
        self.assertIs(body["enough_data"], False)  # D negative, E zero

    def test_empty_window(self):
        body = self.ok(**{"from": "2026-06-01", "to": "2026-06-10"})
        self.assertEqual(body["rows"], [])
        self.assertIs(body["enough_data"], False)
        self.assertEqual(body["total"], "0.00")
        self.assertEqual(body["pareto"], {"items_for_80pct": 0, "total_items": 0})


class ParetoTests(MoversBase):
    def test_items_for_80pct_over_all_products_not_just_limit(self):
        # 10 products each worth 100 -> 8 needed to reach 80%.
        for i in range(10):
            product = self.make_product(f"Even {i:02d}", "6.00")
            self.sale(datetime.date(2026, 3, 2), product, 10, "10.00")
        body = self.ok(limit=3, **RANGE)
        self.assertEqual(len(body["rows"]), 3)
        self.assertEqual(body["pareto"], {"items_for_80pct": 8, "total_items": 10})
        self.assertEqual([r["cumulative_pct"] for r in body["rows"]], ["10.0", "20.0", "30.0"])
        self.assertEqual(body["total"], "1000.00")

    def test_equal_value_ties_reach_80pct_exactly(self):
        # 30 equal products: each share is 3.333..., and summing rounded shares falls just short
        # of 80 at 24 items. The rule compares raw values, so exactly 24 are needed.
        for i in range(30):
            product = self.make_product(f"Tie {i:02d}", "6.00")
            self.sale(datetime.date(2026, 3, 2), product, 10, "10.00")
        body = self.ok(limit=30, **RANGE)
        self.assertEqual(body["pareto"], {"items_for_80pct": 24, "total_items": 30})
        self.assertEqual(body["rows"][23]["cumulative_pct"], "80.0")
        self.assertEqual(body["rows"][-1]["cumulative_pct"], "100.0")

    def test_single_product_dominates(self):
        big = self.make_product("Big", "6.00")
        small = self.make_product("Small", "6.00")
        self.sale(datetime.date(2026, 3, 2), big, 90, "10.00")
        self.sale(datetime.date(2026, 3, 2), small, 10, "10.00")
        body = self.ok(**RANGE)
        self.assertEqual(body["pareto"], {"items_for_80pct": 1, "total_items": 2})
        self.assertEqual(body["rows"][0]["cumulative_pct"], "90.0")
        self.assertEqual(body["rows"][1]["cumulative_pct"], "100.0")


class WarehouseTests(MoversBase):
    def setUp(self):
        super().setUp()
        self.p = self.make_product("Prod P", "6.00")
        self.q = self.make_product("Prod Q", "6.00")
        self.day = datetime.date(2026, 5, 4)
        self.sale(self.day, self.q, 3, "10.00", warehouse=None)  # 30, default wh
        self.sale(self.day, self.p, 7, "10.00", warehouse=self.warehouse2)  # 70
        self.params = {"from": "2026-05-04", "to": "2026-05-04"}

    def test_unfiltered(self):
        body = self.ok(**self.params)
        self.assertIsNone(body["warehouse"])
        self.assertEqual(self.names(body), ["Prod P", "Prod Q"])

    def test_default_warehouse_includes_null_source(self):
        body = self.ok(warehouse=self.warehouse.pk, **self.params)
        self.assertEqual(body["warehouse"], {"id": self.warehouse.pk, "name": self.warehouse.name})
        self.assertEqual(self.names(body), ["Prod Q"])
        self.assertEqual(body["rows"][0]["revenue"], "30.00")
        self.assertEqual(body["rows"][0]["share_pct"], "100.0")

    def test_second_warehouse_excludes_null_source(self):
        body = self.ok(warehouse=self.warehouse2.pk, **self.params)
        self.assertEqual(body["warehouse"], {"id": self.warehouse2.pk, "name": "Second Store"})
        self.assertEqual(self.names(body), ["Prod P"])
        self.assertEqual(body["total"], "70.00")


class DefaultWindowTests(MoversBase):
    def test_default_window_is_today_minus_29_to_today(self):
        today = timezone.localdate()
        product = self.make_product("Prod W", "6.00")
        self.sale(today, product, 1, "10.00")
        self.sale(today - datetime.timedelta(days=29), product, 2, "10.00")
        self.sale(today - datetime.timedelta(days=30), product, 4, "10.00")
        body = self.ok()
        self.assertEqual(body["to"], today.isoformat())
        self.assertEqual(body["from"], (today - datetime.timedelta(days=29)).isoformat())
        self.assertEqual(body["rows"][0]["revenue"], "30.00")


class ValidationTests(MoversBase):
    def assert_400(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIsInstance(response.json()["detail"], str)

    def test_bad_metric(self):
        self.assert_400(metric="profit", **RANGE)

    def test_empty_metric_and_limit_are_400(self):
        # API.md: a present-but-empty by/sort/metric/limit is a 400, not the default.
        self.assert_400(metric="", **RANGE)
        self.assert_400(limit="", **RANGE)

    def test_bad_limit(self):
        for value in ("0", "101", "-1", "abc", "2.5"):
            self.assert_400(limit=value, **RANGE)

    def test_bad_dates(self):
        self.assert_400(**{"from": "01-03-2026", "to": "2026-03-10"})
        self.assert_400(**{"from": "2026-03-01", "to": "2026-13-40"})
        self.assert_400(**{"from": "2026-03-10", "to": "2026-03-01"})

    def test_window_bounds(self):
        self.assert_400(**{"from": "1999-12-31", "to": "2000-01-31"})
        self.assertEqual(self.get(**{"from": "2000-01-01", "to": "2000-01-31"}).status_code, 200)
        today = timezone.localdate()
        self.assertEqual(
            self.get(**{"from": str(today), "to": str(today + datetime.timedelta(days=366))}).status_code, 200
        )
        self.assert_400(**{"from": str(today), "to": str(today + datetime.timedelta(days=367))})
        self.assert_400(**{"from": "0001-01-01", "to": "9999-12-31"})

    def test_bad_warehouse(self):
        self.assert_400(warehouse="abc", **RANGE)
        self.assert_400(warehouse="999999", **RANGE)


class BaseUnitQtyTests(MoversBase):
    """qty is in base units: quantity x conversion_factor, minus credit-note quantities
    (which create_credit_note already stores in base units)."""

    def test_box_line_counts_base_units_and_credit_subtracts_once(self):
        product = self.make_product("Boxed", "6.00")
        with self.at(D1):
            invoice = create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                line_items=[{
                    "product": product, "quantity": Decimal("2"), "conversion_factor": Decimal("12"),
                    "rate_charged": Decimal("10.00"), "tax_rate": Decimal("18.00"),
                }],
            )
        create_credit_note(
            original_invoice=invoice,
            reason="movers test",
            created_by=self.admin,
            line_items=[{
                "invoice_line_item": invoice.line_items.get(), "product": product,
                "quantity": Decimal("1"), "conversion_factor": Decimal("12"),
            }],
        )
        body = self.ok(metric="qty", **RANGE)
        self.assertEqual(D(body["rows"][0]["value"]), Decimal("12"))  # 24 sold - 12 credited


class ReviewFixTests(MoversBase):
    def test_only_an_old_to_defaults_from_to_its_own_window(self):
        body = self.ok(to="2026-03-31")
        self.assertEqual((body["from"], body["to"]), ("2026-03-02", "2026-03-31"))
