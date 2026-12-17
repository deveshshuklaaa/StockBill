"""Contract tests for GET /api/analytics/margins/ (see analytics/API.md)."""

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
from inventory.models import Category, Product, Supplier, TaxRate, Warehouse
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

URL = "/api/analytics/margins/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
QTY_RE = re.compile(r"^-?\d+\.\d{3}$")
PCT_RE = re.compile(r"^-?\d+\.\d$")

MON = datetime.date(2026, 3, 2)
RANGE = {"from": "2026-03-01", "to": "2026-03-31"}


def D(value):
    return Decimal(str(value))


class MarginsBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="mg-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="mg-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="Margin Business",
            gstin="27MARGN1234A1Z5",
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
            name="Margin Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.cust_a = Customer.objects.create(
            name="Cust A", state_code="27", credit_limit=Decimal("10000000")
        )
        cls.cust_b = Customer.objects.create(
            name="Cust B", state_code="27", credit_limit=Decimal("10000000")
        )
        cls.category = Category.objects.create(code="HW", name="Hardware")

    # -- helpers -----------------------------------------------------------
    @classmethod
    def make_product(cls, name, cost, category=None):
        product = Product.objects.create(
            name=name,
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("10.00"),
            cost_price=Decimal("0"),
            tax=cls.tax,
            current_stock=0,
            catalogue_category=category,
        )
        for wh in (cls.warehouse, cls.warehouse2):
            cls.purchase(product, wh, cost)
        return product

    @classmethod
    def purchase(cls, product, warehouse, cost, qty="5000"):
        create_purchase(
            supplier=cls.supplier,
            warehouse=warehouse,
            invoice_date=datetime.date(2025, 1, 1),
            line_items=[{"product": product, "quantity": Decimal(qty), "rate": Decimal(str(cost))}],
            created_by=cls.admin,
            post=True,
        )

    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def sale(self, on, lines, customer=None, warehouse=None, state=Invoice.STATE_POSTED):
        """lines: list of (product, qty, rate). Tax-exclusive 18%."""
        with self.at(on):
            return create_invoice(
                customer=customer or self.cust_a,
                created_by=self.admin,
                payment_type="credit",
                state=state,
                source_warehouse=warehouse,
                line_items=[
                    {
                        "product": p,
                        "quantity": Decimal(str(q)),
                        "rate_charged": Decimal(str(r)),
                        "tax_rate": Decimal("18.00"),
                    }
                    for p, q, r in lines
                ],
            )

    def credit(self, invoice, product, qty):
        line = invoice.line_items.get(product=product)
        return create_credit_note(
            original_invoice=invoice,
            reason="margin test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": product, "quantity": Decimal(str(qty))}
            ],
        )

    def get(self, **params):
        return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()

    def rows(self, body):
        return {r["key"]["name"]: r for r in body["rows"]}

    def names(self, body):
        return [r["key"]["name"] for r in body["rows"]]

    def setUp(self):
        self.client.force_authenticate(self.admin)


class MarginsData(MarginsBase):
    """Standard scenario, all invoices dated MON.

    Alpha (cost 6, hardware): 10 @ 10  -> rev 100, cogs 60,  margin 40,  mp 40.0,  markup 66.7
    Beta  (cost 8, hardware):  5 @ 20  -> rev 100, cogs 40,  margin 60,  mp 60.0,  markup 150.0
    Gamma (cost 10, none):    10 @ 8   -> rev 80,  cogs 100, margin -20, mp -25.0, markup -20.0
    inv1 (Cust A): Alpha + Beta; inv2 (Cust B): Gamma.
    """

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.alpha = cls.make_product("Alpha", "6.00", cls.category)
        cls.beta = cls.make_product("Beta", "8.00", cls.category)
        cls.gamma = cls.make_product("Gamma", "10.00")

    def setUp(self):
        super().setUp()
        self.inv1 = self.sale(MON, [(self.alpha, 10, "10.00"), (self.beta, 5, "20.00")], self.cust_a)
        self.inv2 = self.sale(MON, [(self.gamma, 10, "8.00")], self.cust_b)


class PermissionTests(MarginsBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL, RANGE).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get(**RANGE)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("rows", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get(**RANGE).status_code, 200)


class ProductRowTests(MarginsData):
    def test_envelope_and_default_params(self):
        body = self.ok(**RANGE)
        self.assertEqual(body["from"], "2026-03-01")
        self.assertEqual(body["to"], "2026-03-31")
        self.assertEqual(body["by"], "product")
        self.assertEqual(body["sort"], "margin")
        self.assertIsNone(body["warehouse"])

    def test_exact_values_per_product(self):
        rows = self.rows(self.ok(**RANGE))
        self.assertEqual(set(rows), {"Alpha", "Beta", "Gamma"})
        expected = {
            "Alpha": ("100.00", "60.00", "40.00", "40.0", "66.7", "10.000"),
            "Beta": ("100.00", "40.00", "60.00", "60.0", "150.0", "5.000"),
            "Gamma": ("80.00", "100.00", "-20.00", "-25.0", "-20.0", "10.000"),
        }
        for name, (rev, cogs, margin, mp, mk, qty) in expected.items():
            row = rows[name]
            self.assertEqual(row["revenue"], rev, name)
            self.assertEqual(row["cogs"], cogs, name)
            self.assertEqual(row["margin"], margin, name)
            self.assertEqual(row["margin_pct"], mp, name)
            self.assertEqual(row["markup_pct"], mk, name)
            self.assertEqual(row["qty"], qty, name)

    def test_key_has_product_id_and_name(self):
        rows = self.rows(self.ok(**RANGE))
        self.assertEqual(rows["Alpha"]["key"], {"id": self.alpha.pk, "name": "Alpha"})

    def test_revenue_is_tax_exclusive(self):
        # Alpha invoice total is 118 incl. 18% GST but revenue must be 100.
        self.assertEqual(self.rows(self.ok(**RANGE))["Alpha"]["revenue"], "100.00")

    def test_formats(self):
        body = self.ok(**RANGE)
        for row in body["rows"]:
            for k in ("revenue", "cogs", "margin"):
                self.assertRegex(row[k], MONEY_RE, k)
            self.assertRegex(row["qty"], QTY_RE)
            self.assertRegex(row["margin_pct"], PCT_RE)
            self.assertRegex(row["markup_pct"], PCT_RE)
        for k in ("revenue", "cogs", "margin"):
            self.assertRegex(body["totals"][k], MONEY_RE, k)
        self.assertRegex(body["totals"]["margin_pct"], PCT_RE)
        self.assertRegex(body["totals"]["markup_pct"], PCT_RE)

    def test_totals_cover_all_rows(self):
        body = self.ok(**RANGE)
        totals = body["totals"]
        self.assertEqual(totals["revenue"], "280.00")
        self.assertEqual(totals["cogs"], "200.00")
        self.assertEqual(totals["margin"], "80.00")
        self.assertEqual(totals["margin_pct"], "28.6")  # 80 / 280
        self.assertEqual(totals["markup_pct"], "40.0")  # 80 / 200
        for k in ("revenue", "cogs", "margin"):
            self.assertEqual(sum(D(r[k]) for r in body["rows"]), D(totals[k]), k)

    def test_draft_and_cancelled_excluded(self):
        self.sale(MON, [(self.alpha, 3, "10.00")], state=Invoice.STATE_DRAFT)
        cancelled = self.sale(MON, [(self.alpha, 4, "10.00")])
        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="margin test")
        body = self.ok(**RANGE)
        self.assertEqual(self.rows(body)["Alpha"]["revenue"], "100.00")
        self.assertEqual(self.rows(body)["Alpha"]["qty"], "10.000")
        self.assertEqual(body["totals"]["revenue"], "280.00")

    def test_inclusive_date_boundaries(self):
        self.sale(datetime.date(2026, 4, 1), [(self.alpha, 1, "10.00")])
        self.sale(datetime.date(2026, 2, 28), [(self.alpha, 1, "10.00")])
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        self.assertEqual(body["totals"]["revenue"], "280.00")
        body = self.ok(**{"from": "2026-03-03", "to": "2026-03-31"})
        self.assertEqual(body["rows"], [])


class EmptyAndOmissionTests(MarginsData):
    def test_empty_window_has_no_rows_and_null_pcts(self):
        body = self.ok(**{"from": "2026-06-01", "to": "2026-06-10"})
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["totals"]["revenue"], "0.00")
        self.assertEqual(body["totals"]["cogs"], "0.00")
        self.assertEqual(body["totals"]["margin"], "0.00")
        self.assertIsNone(body["totals"]["margin_pct"])
        self.assertIsNone(body["totals"]["markup_pct"])

    def test_fully_credited_product_row_is_omitted(self):
        self.credit(self.inv2, self.gamma, 10)  # revenue 0 and cogs 0
        body = self.ok(**RANGE)
        self.assertEqual(self.names(body), ["Beta", "Alpha"])
        self.assertEqual(body["totals"]["revenue"], "200.00")
        self.assertEqual(body["totals"]["cogs"], "100.00")
        # Customer B has nothing left either.
        by_customer = self.ok(by="customer", **RANGE)
        self.assertEqual(self.names(by_customer), ["Cust A"])

    def test_zero_revenue_with_cost_is_kept_with_null_margin_pct(self):
        free = self.make_product("Freebie", "6.00")
        self.sale(MON, [(free, 2, "0.00")])
        row = self.rows(self.ok(**RANGE))["Freebie"]
        self.assertEqual(row["revenue"], "0.00")
        self.assertEqual(row["cogs"], "12.00")
        self.assertEqual(row["margin"], "-12.00")
        self.assertIsNone(row["margin_pct"])
        self.assertEqual(row["markup_pct"], "-100.0")

    def test_zero_cost_with_revenue_has_null_markup_pct(self):
        costless = self.make_product("Costless", "0.00")
        self.sale(MON, [(costless, 2, "10.00")])
        row = self.rows(self.ok(**RANGE))["Costless"]
        self.assertEqual(row["revenue"], "20.00")
        self.assertEqual(row["cogs"], "0.00")
        self.assertEqual(row["margin"], "20.00")
        self.assertEqual(row["margin_pct"], "100.0")
        self.assertIsNone(row["markup_pct"])


class GroupingTests(MarginsData):
    def test_by_customer(self):
        body = self.ok(by="customer", **RANGE)
        self.assertEqual(body["by"], "customer")
        rows = self.rows(body)
        self.assertEqual(rows["Cust A"]["key"], {"id": self.cust_a.pk, "name": "Cust A"})
        self.assertEqual(rows["Cust A"]["revenue"], "200.00")
        self.assertEqual(rows["Cust A"]["cogs"], "100.00")
        self.assertEqual(rows["Cust A"]["margin"], "100.00")
        self.assertEqual(rows["Cust A"]["margin_pct"], "50.0")
        self.assertEqual(rows["Cust A"]["markup_pct"], "100.0")
        self.assertEqual(rows["Cust A"]["qty"], "15.000")
        self.assertEqual(rows["Cust B"]["revenue"], "80.00")
        self.assertEqual(rows["Cust B"]["margin"], "-20.00")
        self.assertEqual(self.names(body), ["Cust A", "Cust B"])
        self.assertEqual(body["totals"]["revenue"], "280.00")

    def test_by_customer_groups_walk_in_sales(self):
        # A cash sale with no customer is grouped under the "Walk-in customer" key.
        with self.at(MON):
            create_invoice(
                customer=None,
                created_by=self.admin,
                payment_type="cash",
                line_items=[
                    {
                        "product": self.alpha,
                        "quantity": Decimal("3"),
                        "rate_charged": Decimal("10.00"),
                        "tax_rate": Decimal("18.00"),
                    }
                ],
            )
        body = self.ok(by="customer", **RANGE)
        rows = self.rows(body)
        self.assertEqual(rows["Walk-in customer"]["key"], {"id": None, "name": "Walk-in customer"})
        self.assertEqual(rows["Walk-in customer"]["revenue"], "30.00")
        self.assertEqual(rows["Walk-in customer"]["cogs"], "18.00")
        self.assertEqual(rows["Walk-in customer"]["margin"], "12.00")
        self.assertEqual(body["totals"]["revenue"], "310.00")

    def test_by_category_with_uncategorised(self):
        body = self.ok(by="category", **RANGE)
        self.assertEqual(body["by"], "category")
        rows = self.rows(body)
        self.assertEqual(set(rows), {"Hardware", "Uncategorised"})
        self.assertEqual(rows["Hardware"]["key"], {"id": self.category.pk, "name": "Hardware"})
        self.assertEqual(rows["Uncategorised"]["key"], {"id": None, "name": "Uncategorised"})
        self.assertEqual(rows["Hardware"]["revenue"], "200.00")
        self.assertEqual(rows["Hardware"]["cogs"], "100.00")
        self.assertEqual(rows["Hardware"]["margin"], "100.00")
        self.assertEqual(rows["Hardware"]["margin_pct"], "50.0")
        self.assertEqual(rows["Uncategorised"]["revenue"], "80.00")
        self.assertEqual(rows["Uncategorised"]["margin"], "-20.00")
        self.assertEqual(rows["Uncategorised"]["margin_pct"], "-25.0")
        self.assertEqual(self.names(body), ["Hardware", "Uncategorised"])
        self.assertEqual(body["totals"]["margin"], "80.00")


class SortTests(MarginsData):
    def test_default_sort_is_margin_desc(self):
        self.assertEqual(self.names(self.ok(**RANGE)), ["Beta", "Alpha", "Gamma"])

    def test_sort_margin_explicit(self):
        body = self.ok(sort="margin", **RANGE)
        self.assertEqual(body["sort"], "margin")
        self.assertEqual(self.names(body), ["Beta", "Alpha", "Gamma"])

    def test_sort_margin_pct(self):
        body = self.ok(sort="margin_pct", **RANGE)
        self.assertEqual(body["sort"], "margin_pct")
        self.assertEqual(self.names(body), ["Beta", "Alpha", "Gamma"])

    def test_sort_margin_pct_differs_from_margin_sort(self):
        # Delta: rev 20, cogs 4 -> margin 16 (smaller than Alpha's 40), mp 80.0 (larger than Beta's 60).
        delta = self.make_product("Delta", "2.00")
        self.sale(MON, [(delta, 2, "10.00")])
        self.assertEqual(self.names(self.ok(sort="margin", **RANGE)), ["Beta", "Alpha", "Delta", "Gamma"])
        self.assertEqual(self.names(self.ok(sort="margin_pct", **RANGE)), ["Delta", "Beta", "Alpha", "Gamma"])

    def test_sort_revenue_ties_broken_by_name_ascending(self):
        # Alpha and Beta both have revenue 100.00.
        body = self.ok(sort="revenue", **RANGE)
        self.assertEqual(body["sort"], "revenue")
        self.assertEqual(self.names(body), ["Alpha", "Beta", "Gamma"])

    def test_tie_break_by_name_for_margin(self):
        zulu = self.make_product("Zulu", "6.00")
        aardvark = self.make_product("Aardvark", "6.00")
        # Same numbers as Alpha: margin 40.00
        self.sale(MON, [(zulu, 10, "10.00"), (aardvark, 10, "10.00")])
        self.assertEqual(
            self.names(self.ok(sort="margin", **RANGE)),
            ["Beta", "Aardvark", "Alpha", "Zulu", "Gamma"],
        )
        self.assertEqual(
            self.names(self.ok(sort="margin_pct", **RANGE)),
            ["Beta", "Aardvark", "Alpha", "Zulu", "Gamma"],
        )


class CreditNoteTests(MarginsData):
    def test_credit_note_reduces_revenue_and_cogs(self):
        self.credit(self.inv1, self.alpha, 2)  # revenue -20, cogs -12 (2 x 6)
        body = self.ok(**RANGE)
        alpha = self.rows(body)["Alpha"]
        self.assertEqual(alpha["revenue"], "80.00")
        self.assertEqual(alpha["cogs"], "48.00")
        self.assertEqual(alpha["margin"], "32.00")
        self.assertEqual(alpha["margin_pct"], "40.0")
        self.assertEqual(alpha["markup_pct"], "66.7")
        self.assertEqual(alpha["qty"], "8.000")
        totals = body["totals"]
        self.assertEqual(totals["revenue"], "260.00")
        self.assertEqual(totals["cogs"], "188.00")
        self.assertEqual(totals["margin"], "72.00")
        self.assertEqual(totals["margin_pct"], "27.7")
        self.assertEqual(totals["markup_pct"], "38.3")

    def test_cogs_reversal_uses_cost_price_snapshot_not_current_cost(self):
        # Raise Alpha's moving-average cost after the sale; the reversal must
        # still use the snapshot (6.00), not the new average cost.
        self.purchase(self.alpha, self.warehouse, "26.00", qty="5000")
        self.credit(self.inv1, self.alpha, 2)
        alpha = self.rows(self.ok(**RANGE))["Alpha"]
        self.assertEqual(alpha["cogs"], "48.00")
        self.assertEqual(alpha["revenue"], "80.00")

    def test_credit_note_applies_in_original_invoice_period(self):
        self.credit(self.inv1, self.alpha, 2)  # created "today", not in March
        today = timezone.localdate()
        body = self.ok(**{"from": str(today), "to": str(today)})
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["totals"]["revenue"], "0.00")

    def test_credit_note_affects_customer_and_category_grouping(self):
        self.credit(self.inv1, self.alpha, 2)
        cust = self.rows(self.ok(by="customer", **RANGE))["Cust A"]
        self.assertEqual(cust["revenue"], "180.00")
        self.assertEqual(cust["cogs"], "88.00")
        cat = self.rows(self.ok(by="category", **RANGE))["Hardware"]
        self.assertEqual(cat["revenue"], "180.00")
        self.assertEqual(cat["cogs"], "88.00")

    def test_multiple_credit_notes_on_one_line(self):
        self.credit(self.inv1, self.alpha, 2)
        self.credit(self.inv1, self.alpha, 3)
        alpha = self.rows(self.ok(**RANGE))["Alpha"]
        self.assertEqual(alpha["revenue"], "50.00")
        self.assertEqual(alpha["cogs"], "30.00")
        self.assertEqual(alpha["qty"], "5.000")

    def test_reconciles_with_profit_report(self):
        self.credit(self.inv1, self.alpha, 2)
        self.credit(self.inv2, self.gamma, 4)
        self.sale(datetime.date(2026, 3, 20), [(self.beta, 3, "20.00")])
        self.sale(MON, [(self.beta, 1, "20.00")], state=Invoice.STATE_DRAFT)
        body = self.ok(**RANGE)
        profit = self.client.get("/api/reports/profit/", RANGE)
        self.assertEqual(profit.status_code, 200)
        profit = profit.json()
        revenue = sum(D(r["revenue"]) for r in body["rows"])
        cogs = sum(D(r["cogs"]) for r in body["rows"])
        self.assertEqual(revenue, D(profit["taxable_sales_revenue"]))
        self.assertEqual(cogs, D(profit["taxable_cogs"]))
        self.assertEqual(D(body["totals"]["revenue"]), D(profit["taxable_sales_revenue"]))
        self.assertEqual(D(body["totals"]["cogs"]), D(profit["taxable_cogs"]))
        # 100-20 + 100 + 80-32 + 60 = 288 ; 60-12 + 40 + 100-40 + 24 = 172
        self.assertEqual(revenue, Decimal("288.00"))
        self.assertEqual(cogs, Decimal("172.00"))


class WarehouseTests(MarginsBase):
    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.alpha = cls.make_product("Alpha", "6.00")
        cls.beta = cls.make_product("Beta", "8.00")

    def setUp(self):
        super().setUp()
        self.sale(MON, [(self.alpha, 10, "10.00")], warehouse=None)  # null = default
        self.sale(MON, [(self.beta, 5, "20.00")], warehouse=self.warehouse2)

    def test_unfiltered_includes_all(self):
        body = self.ok(**RANGE)
        self.assertIsNone(body["warehouse"])
        self.assertEqual(set(self.names(body)), {"Alpha", "Beta"})

    def test_default_warehouse_matches_null_source(self):
        body = self.ok(warehouse=self.warehouse.pk, **RANGE)
        self.assertEqual(body["warehouse"], {"id": self.warehouse.pk, "name": self.warehouse.name})
        self.assertEqual(self.names(body), ["Alpha"])
        self.assertEqual(body["totals"]["revenue"], "100.00")

    def test_default_warehouse_also_matches_explicit_source(self):
        self.sale(MON, [(self.alpha, 1, "10.00")], warehouse=self.warehouse)
        body = self.ok(warehouse=self.warehouse.pk, **RANGE)
        self.assertEqual(self.rows(body)["Alpha"]["revenue"], "110.00")

    def test_second_warehouse_excludes_null_source(self):
        body = self.ok(warehouse=self.warehouse2.pk, **RANGE)
        self.assertEqual(body["warehouse"], {"id": self.warehouse2.pk, "name": "Second Store"})
        self.assertEqual(self.names(body), ["Beta"])
        self.assertEqual(body["totals"]["revenue"], "100.00")
        self.assertEqual(body["totals"]["cogs"], "40.00")


class DefaultWindowTests(MarginsBase):
    def test_default_window_is_today_minus_29_to_today(self):
        today = timezone.localdate()
        alpha = self.make_product("Alpha", "6.00")
        self.sale(today, [(alpha, 1, "10.00")])
        self.sale(today - datetime.timedelta(days=29), [(alpha, 2, "10.00")])
        self.sale(today - datetime.timedelta(days=30), [(alpha, 4, "10.00")])
        body = self.ok()
        self.assertEqual(body["to"], today.isoformat())
        self.assertEqual(body["from"], (today - datetime.timedelta(days=29)).isoformat())
        self.assertEqual(self.rows(body)["Alpha"]["revenue"], "30.00")
        self.assertEqual(self.rows(body)["Alpha"]["qty"], "3.000")

    def test_only_from_defaults_to_today(self):
        today = timezone.localdate()
        body = self.ok(**{"from": (today - datetime.timedelta(days=3)).isoformat()})
        self.assertEqual(body["to"], today.isoformat())


class ValidationTests(MarginsBase):
    def assert_400(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIsInstance(response.json()["detail"], str)

    def test_bad_by(self):
        self.assert_400(by="supplier", **RANGE)

    def test_empty_by_and_sort_are_400(self):
        # API.md: a present-but-empty by/sort/metric/limit is a 400, not the default.
        self.assert_400(by="", **RANGE)
        self.assert_400(sort="", **RANGE)

    def test_bad_sort(self):
        self.assert_400(sort="qty", **RANGE)
        self.assert_400(sort="name", **RANGE)

    def test_bad_dates(self):
        self.assert_400(**{"from": "01-03-2026", "to": "2026-03-10"})
        self.assert_400(**{"from": "2026-03-01", "to": "2026-13-40"})

    def test_from_after_to(self):
        self.assert_400(**{"from": "2026-03-10", "to": "2026-03-01"})

    def test_window_bounds(self):
        self.assert_400(**{"from": "1999-12-31", "to": "2000-01-31"})
        self.assertEqual(self.get(**{"from": "2000-01-01", "to": "2000-01-31"}).status_code, 200)
        today = timezone.localdate()
        ok_to = today + datetime.timedelta(days=366)
        bad_to = today + datetime.timedelta(days=367)
        self.assertEqual(self.get(**{"from": str(today), "to": str(ok_to)}).status_code, 200)
        self.assert_400(**{"from": str(today), "to": str(bad_to)})
        self.assert_400(**{"from": "0001-01-01", "to": "9999-12-31"})

    def test_from_equal_to_ok(self):
        self.assertEqual(self.get(**{"from": "2026-03-10", "to": "2026-03-10"}).status_code, 200)

    def test_bad_warehouse(self):
        self.assert_400(warehouse="abc", **RANGE)
        self.assert_400(warehouse="999999", **RANGE)
