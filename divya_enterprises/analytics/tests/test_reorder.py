"""Contract tests for GET /api/analytics/reorder/ (see analytics/API.md, Phase 3)."""

import datetime
import re
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, Invoice
from billing.services import create_credit_note, create_invoice
from customers.models import Customer
from inventory.models import Product, StockLedger, Supplier, TaxRate, Warehouse
from inventory.purchase_services import cancel_purchase, create_purchase
from inventory.services import adjust_inventory, get_damaged_warehouse, get_default_warehouse

User = get_user_model()

URL = "/api/analytics/reorder/"
QTY_RE = re.compile(r"^-?\d+\.\d{3}$")
MONEY_KEY_RE = re.compile(r"cost|price|value|rate|margin|amount|revenue", re.I)


def all_keys(node):
    """Every dict key found anywhere inside a JSON structure."""
    if isinstance(node, dict):
        for key, value in node.items():
            yield key
            yield from all_keys(value)
    elif isinstance(node, list):
        for item in node:
            yield from all_keys(item)


class ReorderBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="ro-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="ro-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="RO Business",
            gstin="27ROBUS1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax, _ = TaxRate.objects.get_or_create(
            name="GST 18%", defaults={"rate": Decimal("18.00")}
        )
        cls.main = get_default_warehouse()
        cls.second = Warehouse.objects.create(name="Second Store", code="SEC")
        cls.damaged = get_damaged_warehouse()
        cls.supplier = Supplier.objects.create(
            name="RO Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.customer = Customer.objects.create(name="RO Customer", state_code="27")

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

    def product(self, name=None, threshold=0, active=True, supplier=None):
        self._n += 1
        return Product.objects.create(
            name=name or f"RO Product {self._n:02d}",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("20.00"),
            cost_price=Decimal("0"),
            tax=self.tax,
            current_stock=0,
            low_stock_threshold=Decimal(str(threshold)),
            is_active=active,
            supplier=supplier,
        )

    def stock(self, product, qty, days_ago, warehouse=None, post=True):
        day = self.ago(days_ago)
        with self.at(day):
            return create_purchase(
                supplier=self.supplier,
                warehouse=warehouse or self.main,
                invoice_date=day,
                line_items=[
                    {"product": product, "quantity": Decimal(str(qty)), "rate": Decimal("10.00")}
                ],
                created_by=self.admin,
                post=post,
            )

    def stock_damaged(self, product, qty, days_ago):
        with self.at(self.ago(days_ago)):
            adjust_inventory(
                product=product,
                quantity_delta=Decimal(str(qty)),
                movement_type=StockLedger.STOCK_ADJUSTMENT_IN,
                created_by=self.admin,
                reason="ro test",
                warehouse=self.damaged,
            )

    def sell(self, product, qty, days_ago, state=Invoice.STATE_POSTED, warehouse=None, factor=None):
        item = {
            "product": product,
            "quantity": Decimal(str(qty)),
            "rate_charged": Decimal("20.00"),
            "tax_rate": Decimal("18.00"),
        }
        if factor is not None:
            item["conversion_factor"] = Decimal(str(factor))
        with self.at(self.ago(days_ago)):
            return create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                state=state,
                source_warehouse=warehouse,
                line_items=[item],
            )

    def credit(self, invoice, product, qty):
        line = invoice.line_items.get(product=product)
        return create_credit_note(
            original_invoice=invoice,
            reason="ro test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": product, "quantity": Decimal(str(qty))}
            ],
        )

    def lead_history(self, product, days_list, qty=10):
        for d in days_list:
            self.stock(product, qty, d)

    # ---- requests -------------------------------------------------------
    def get(self, **params):
        return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()

    def names(self, body):
        return [r["product"]["name"] for r in body["rows"]]

    def row(self, body, product):
        rows = [r for r in body["rows"] if r["product"]["id"] == product.pk]
        return rows[0] if rows else None


class PermissionTests(ReorderBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL).status_code, 403)

    def test_staff_gets_200(self):
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.get().status_code, 200)

    def test_admin_gets_200(self):
        self.assertEqual(self.get().status_code, 200)


class ValidationTests(ReorderBase):
    def test_invalid_values_are_400_with_detail(self):
        cases = {
            "days": ["13", "366", "abc", "14.5", "0", "-1"],
            "safety_days": ["-1", "61", "x", "1.5"],
            "cover_days": ["6", "121", "x", "7.5"],
            "default_lead_days": ["0", "61", "x", "2.5"],
            "warehouse": ["abc", "999999", "1.5"],
        }
        for name, values in cases.items():
            for value in values:
                response = self.get(**{name: value})
                self.assertEqual(response.status_code, 400, f"{name}={value}")
                self.assertIsInstance(response.json()["detail"], str)

    def test_bounds_accepted_and_echoed(self):
        for name, low, high in (
            ("days", 14, 365),
            ("safety_days", 0, 60),
            ("cover_days", 7, 120),
            ("default_lead_days", 1, 60),
        ):
            for value in (low, high):
                body = self.ok(**{name: value})
                self.assertEqual(body["params"][name], value)

    def test_defaults_echoed(self):
        body = self.ok()
        self.assertEqual(
            body["params"],
            {"days": 90, "safety_days": 7, "cover_days": 30, "default_lead_days": 7},
        )

    def test_empty_response_shape(self):
        body = self.ok()
        self.assertEqual(body["as_of"], self.today.isoformat())
        self.assertIsNone(body["warehouse"])
        self.assertEqual(body["rows"], [])
        self.assertEqual(
            body["counts"], {"listed": 0, "out_of_stock": 0, "estimated_lead_time": 0}
        )
        self.assertIs(body["enough_data"], False)
        self.assertIsInstance(body["formula"], str)
        self.assertTrue(body["formula"])

    def test_warehouse_echoed(self):
        body = self.ok(warehouse=self.second.pk)
        self.assertEqual(body["warehouse"]["id"], self.second.pk)


class FormulaTests(ReorderBase):
    def test_hand_computed_defaults(self):
        sup_product = self.product("Formula A", supplier=self.supplier)
        self.stock(sup_product, 50, 100)
        self.sell(sup_product, 30, 10)
        self.sell(sup_product, 15, 5)
        row = self.row(self.ok(), sup_product)
        self.assertIsNotNone(row)
        # net_sold 45 / 90 days = 0.5; lead 7 (default); safety 0.5*7
        self.assertEqual(row["product"]["name"], "Formula A")
        self.assertEqual(row["product"]["unit"], "piece")
        self.assertIn("category", row["product"])
        self.assertEqual(row["supplier"], {"id": self.supplier.pk, "name": "RO Supplier"})
        self.assertEqual(row["on_hand"], "5.000")
        self.assertEqual(row["effective_days"], 90)
        self.assertEqual(row["sales_days"], 2)
        self.assertEqual(row["avg_daily_sales"], "0.500")
        self.assertEqual(row["lead_time_days"], 7)
        self.assertEqual(row["lead_time_source"], "default")
        self.assertEqual(row["safety_stock"], "3.500")
        self.assertEqual(row["reorder_point"], "7.000")
        self.assertEqual(row["low_stock_threshold"], "0.000")
        # order_up_to = 7 + 0.5*30 = 22; suggested = ceil(22 - 5) = 17
        self.assertEqual(row["suggested_qty"], "17.000")
        self.assertEqual(row["days_of_cover"], 10)
        self.assertEqual(row["stockouts"], 0)
        for key in ("on_hand", "avg_daily_sales", "safety_stock", "reorder_point",
                    "low_stock_threshold", "suggested_qty"):
            self.assertRegex(row[key], QTY_RE, key)

    def test_hand_computed_custom_params(self):
        p = self.product()
        self.stock(p, 50, 100)
        self.sell(p, 30, 10)
        self.sell(p, 15, 5)
        row = self.row(self.ok(days=30, safety_days=2, cover_days=10, default_lead_days=4), p)
        # avg 45/30 = 1.5; safety 3; rp = 1.5*4 + 3 = 9; up_to = 9 + 15 = 24; suggested 19
        self.assertEqual(row["effective_days"], 30)
        self.assertEqual(row["avg_daily_sales"], "1.500")
        self.assertEqual(row["lead_time_days"], 4)
        self.assertEqual(row["safety_stock"], "3.000")
        self.assertEqual(row["reorder_point"], "9.000")
        self.assertEqual(row["suggested_qty"], "19.000")
        self.assertEqual(row["days_of_cover"], 3)

    def test_suggested_qty_rounds_up_and_cover_floors(self):
        p = self.product()
        self.stock(p, 14, 100)
        self.sell(p, 11, 3)
        row = self.row(self.ok(days=30), p)
        # avg 11/30 = 0.36667; safety 2.5667; rp 5.1333; up_to 16.1333; on_hand 3
        self.assertEqual(row["on_hand"], "3.000")
        self.assertEqual(row["avg_daily_sales"], "0.367")
        self.assertEqual(row["safety_stock"], "2.567")
        self.assertEqual(row["reorder_point"], "5.133")
        self.assertEqual(row["suggested_qty"], "14.000")  # ceil(13.1333)
        self.assertEqual(row["days_of_cover"], 8)  # floor(8.18)

    def test_days_of_cover_zero_when_out_of_stock_with_sales(self):
        p = self.product(threshold=3)
        self.stock(p, 5, 100)
        self.sell(p, 5, 4)
        row = self.row(self.ok(), p)
        self.assertEqual(row["on_hand"], "0.000")
        self.assertEqual(row["days_of_cover"], 0)

    def test_days_of_cover_null_without_sales(self):
        p = self.product(threshold=10)
        self.stock(p, 4, 100)
        row = self.row(self.ok(), p)
        self.assertEqual(row["avg_daily_sales"], "0.000")
        self.assertIsNone(row["days_of_cover"])


class BaseUnitTests(ReorderBase):
    def test_carton_sale_counts_conversion_factor_times(self):
        p = self.product(threshold=1000)
        self.stock(p, 500, 100)
        self.sell(p, 2, 5, factor=12)  # 2 cartons of 12 = 24 base units
        row = self.row(self.ok(days=30), p)
        self.assertEqual(row["on_hand"], "476.000")
        self.assertEqual(row["avg_daily_sales"], "0.800")  # 24 / 30

    def test_credit_note_reduces_net_sold(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 100)
        invoice = self.sell(p, 20, 10)
        self.credit(invoice, p, 5)
        row = self.row(self.ok(days=30), p)
        self.assertEqual(row["avg_daily_sales"], "0.500")  # (20 - 5) / 30

    def test_credit_note_on_carton_line_subtracts_base_units_once(self):
        # create_credit_note stores reversal quantities in base units: crediting
        # 1 carton of 12 reverses 12 base units, not 12 x 12.
        p = self.product(threshold=1000)
        self.stock(p, 500, 100)
        invoice = self.sell(p, 2, 5, factor=12)  # 24 base units
        line = invoice.line_items.get(product=p)
        create_credit_note(
            original_invoice=invoice,
            reason="ro test",
            created_by=self.admin,
            line_items=[{"invoice_line_item": line, "product": p, "quantity": Decimal("1"), "conversion_factor": Decimal("12")}],
        )
        row = self.row(self.ok(days=30), p)
        self.assertEqual(row["avg_daily_sales"], "0.400")  # (24 - 12) / 30

    def test_draft_and_cancelled_style_sales_ignored(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 100)
        self.sell(p, 10, 5, state=Invoice.STATE_DRAFT)
        row = self.row(self.ok(days=30), p)
        self.assertEqual(row["avg_daily_sales"], "0.000")
        self.assertEqual(row["sales_days"], 0)

    def test_sale_outside_window_ignored(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 200)
        self.sell(p, 10, 40)
        row = self.row(self.ok(days=30), p)
        self.assertEqual(row["avg_daily_sales"], "0.000")


class EffectiveDaysTests(ReorderBase):
    def test_new_product_uses_days_since_first_stocked(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 20)
        self.sell(p, 21, 1)
        row = self.row(self.ok(), p)
        # contract: min(days, today - first_stocked + 1) = 21
        self.assertEqual(row["effective_days"], 21)
        self.assertEqual(row["avg_daily_sales"], "1.000")

    def test_effective_days_floored_at_seven(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 2)
        self.sell(p, 7, 1)
        row = self.row(self.ok(), p)
        self.assertEqual(row["effective_days"], 7)
        self.assertEqual(row["avg_daily_sales"], "1.000")

    def test_old_product_capped_at_days(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 300)
        row = self.row(self.ok(days=60), p)
        self.assertEqual(row["effective_days"], 60)


class LeadTimeTests(ReorderBase):
    def lead(self, product, **params):
        row = self.row(self.ok(**params), product)
        self.assertIsNotNone(row)
        return row["lead_time_days"], row["lead_time_source"]

    def test_three_posted_purchases_give_rounded_gap(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [100, 97, 93])  # 7 days / 2 gaps = 3.5 -> 4 (half-up)
        self.assertEqual(self.lead(p), (4, "purchase_history"))

    def test_exact_gap(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [100, 70, 40])  # 60 / 2 = 30
        self.assertEqual(self.lead(p), (30, "purchase_history"))

    def test_fewer_than_three_uses_default(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [100, 70])
        self.assertEqual(self.lead(p, default_lead_days=9), (9, "default"))

    def test_draft_purchase_ignored(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [100, 70])
        self.stock(p, 10, 40, post=False)
        self.assertEqual(self.lead(p), (7, "default"))

    def test_cancelled_purchase_ignored(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [100, 70])
        third = self.stock(p, 10, 40)
        cancel_purchase(purchase_id=third.pk, cancelled_by=self.admin, reason="ro test")
        self.assertEqual(self.lead(p), (7, "default"))

    def test_purchases_older_than_365_days_ignored(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [400, 100, 70])
        self.assertEqual(self.lead(p), (7, "default"))

    def test_other_product_purchases_not_counted(self):
        p, other = self.product(threshold=1000), self.product(threshold=1000)
        self.lead_history(p, [100, 70])
        self.lead_history(other, [40])
        self.assertEqual(self.lead(p), (7, "default"))

    def test_clamped_to_60(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [300, 200, 100])  # 100 days gap
        self.assertEqual(self.lead(p), (60, "purchase_history"))

    def test_clamped_to_at_least_1(self):
        p = self.product(threshold=1000)
        self.lead_history(p, [50, 50, 50])
        self.assertEqual(self.lead(p), (1, "purchase_history"))

    def test_lead_time_feeds_reorder_point(self):
        p = self.product()
        self.stock(p, 20, 100)
        self.stock(p, 20, 70)
        self.stock(p, 20, 40)  # lead 30
        self.sell(p, 30, 10)  # avg 30/30 = 1.0 over days=30
        row = self.row(self.ok(days=30, safety_days=5), p)
        self.assertEqual(row["lead_time_days"], 30)
        self.assertEqual(row["reorder_point"], "35.000")  # 1*30 + 1*5


class ListingTests(ReorderBase):
    def test_threshold_lists_product_without_sales(self):
        p = self.product(threshold=5)
        self.stock(p, 5, 100)
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertEqual(row["reorder_point"], "5.000")
        self.assertEqual(row["suggested_qty"], "0.000")

    def test_above_reorder_point_not_listed(self):
        p = self.product(threshold=5)
        self.stock(p, 6, 100)
        self.assertIsNone(self.row(self.ok(), p))

    def test_reorder_point_zero_not_listed(self):
        no_stock, stocked = self.product(), self.product()
        self.stock(stocked, 10, 100)
        body = self.ok()
        self.assertIsNone(self.row(body, no_stock))
        self.assertIsNone(self.row(body, stocked))

    def test_threshold_floors_reorder_point_with_sales(self):
        p = self.product(threshold=50)
        self.stock(p, 60, 100)
        self.sell(p, 10, 5)
        row = self.row(self.ok(), p)
        self.assertEqual(row["reorder_point"], "50.000")
        self.assertEqual(row["low_stock_threshold"], "50.000")

    def test_sales_above_threshold_win(self):
        p = self.product(threshold=1)
        self.stock(p, 20, 100)
        self.sell(p, 18, 5)
        row = self.row(self.ok(days=30), p)
        # avg 0.6, rp = 0.6*7 + 0.6*7 = 8.4
        self.assertEqual(row["reorder_point"], "8.400")

    def test_inactive_product_excluded(self):
        p = self.product(threshold=50, active=False)
        self.stock(p, 1, 100)
        self.assertIsNone(self.row(self.ok(), p))

    def test_on_hand_equal_to_reorder_point_is_listed(self):
        p = self.product(threshold=7)
        self.stock(p, 7, 100)
        self.assertIsNotNone(self.row(self.ok(), p))


class WarehouseScopeTests(ReorderBase):
    def test_default_scope_ignores_non_sellable_warehouse(self):
        p = self.product(threshold=5)
        self.stock(p, 3, 100)
        self.stock_damaged(p, 100, 100)
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertEqual(row["on_hand"], "3.000")

    def test_explicit_non_sellable_warehouse(self):
        p = self.product(threshold=5)
        self.stock(p, 3, 100)
        self.stock_damaged(p, 100, 100)
        body = self.ok(warehouse=self.damaged.pk)
        self.assertEqual(body["warehouse"]["id"], self.damaged.pk)
        self.assertIsNone(self.row(body, p))  # 100 on hand > threshold 5

    def test_explicit_warehouse_scopes_stock_and_sales(self):
        p = self.product(threshold=1000)
        self.stock(p, 20, 100, warehouse=self.main)
        self.stock(p, 10, 100, warehouse=self.second)
        self.sell(p, 9, 5, warehouse=self.main)
        everything = self.row(self.ok(days=30), p)
        main = self.row(self.ok(days=30, warehouse=self.main.pk), p)
        second = self.row(self.ok(days=30, warehouse=self.second.pk), p)
        self.assertEqual(everything["on_hand"], "21.000")
        self.assertEqual(everything["avg_daily_sales"], "0.300")
        self.assertEqual(main["on_hand"], "11.000")
        self.assertEqual(main["avg_daily_sales"], "0.300")
        self.assertEqual(second["on_hand"], "10.000")
        self.assertEqual(second["avg_daily_sales"], "0.000")

    def test_null_source_warehouse_counts_for_default(self):
        p = self.product(threshold=1000)
        self.stock(p, 20, 100, warehouse=self.main)
        self.stock(p, 10, 100, warehouse=self.second)
        self.sell(p, 6, 5, warehouse=None)
        main = self.row(self.ok(days=30, warehouse=self.main.pk), p)
        second = self.row(self.ok(days=30, warehouse=self.second.pk), p)
        self.assertEqual(main["avg_daily_sales"], "0.200")
        self.assertEqual(second["avg_daily_sales"], "0.000")


class StockoutTests(ReorderBase):
    def test_counts_sales_that_zero_the_running_stock(self):
        p = self.product(threshold=1)
        self.stock(p, 10, 100)
        self.sell(p, 10, 20)  # stockout 1
        self.stock(p, 10, 15)
        self.sell(p, 10, 5)  # stockout 2
        row = self.row(self.ok(), p)
        self.assertEqual(row["stockouts"], 2)

    def test_stockouts_before_window_not_counted(self):
        p = self.product(threshold=1)
        self.stock(p, 10, 100)
        self.sell(p, 10, 20)  # outside a 14-day window
        self.stock(p, 10, 12)
        self.sell(p, 10, 5)  # inside
        row = self.row(self.ok(days=14), p)
        self.assertEqual(row["stockouts"], 1)

    def test_sale_not_reaching_zero_is_not_a_stockout(self):
        p = self.product(threshold=100)
        self.stock(p, 10, 100)
        self.sell(p, 9, 5)
        self.assertEqual(self.row(self.ok(), p)["stockouts"], 0)

    def test_no_sales_zero_stockouts(self):
        p = self.product(threshold=100)
        self.stock(p, 10, 100)
        self.assertEqual(self.row(self.ok(), p)["stockouts"], 0)


    def test_each_run_out_counts_once(self):
        p = self.product(threshold=1)
        self.stock(p, 10, 100)
        self.sell(p, 10, 20)  # runs out
        self.stock(p, 20, 15)
        self.sell(p, 20, 5)  # runs out again
        self.assertEqual(self.row(self.ok(), p)["stockouts"], 2)

    def test_late_opening_stock_does_not_inflate_stockouts(self):
        # Stock entered (dated) after earlier sales leaves the running total negative for
        # those sales; that is not a run-out from positive stock, so it counts 0.
        p = self.product(threshold=1)
        self.stock(p, 10, 5)
        self.sell(p, 4, 30)
        self.sell(p, 4, 20)
        self.assertEqual(self.row(self.ok(), p)["stockouts"], 0)


class CoverAndSupplierTests(ReorderBase):
    def test_out_of_stock_without_sales_has_zero_cover_and_sorts_first(self):
        empty = self.product(name="AA Empty", threshold=5)
        low = self.product(name="BB Low", threshold=50)
        self.stock(low, 10, 100)
        self.sell(low, 1, 3)
        body = self.ok()
        self.assertEqual(self.row(body, empty)["days_of_cover"], 0)
        self.assertEqual(self.names(body)[0], "AA Empty")

    def test_supplier_falls_back_to_latest_purchase(self):
        p = self.product(threshold=100)
        self.stock(p, 10, 50)
        row = self.row(self.ok(), p)
        self.assertEqual(row["supplier"], {"id": self.supplier.pk, "name": self.supplier.name})

    def test_product_supplier_wins_over_purchase_supplier(self):
        own = Supplier.objects.create(name="Own Supplier", state="Maharashtra", state_code="27")
        p = self.product(threshold=100, supplier=own)
        self.stock(p, 10, 50)
        self.assertEqual(self.row(self.ok(), p)["supplier"]["name"], "Own Supplier")

    def test_no_supplier_anywhere_is_null(self):
        p = self.product(threshold=5)
        self.assertIsNone(self.row(self.ok(), p)["supplier"])


class SortAndCountsTests(ReorderBase):
    def test_sort_order(self):
        p1, p2 = self.product("Sort P1"), self.product("Sort P2")
        self.stock(p1, 40, 100)
        self.sell(p1, 30, 5)  # on_hand 10, cover 10
        self.stock(p2, 32, 100)
        self.sell(p2, 30, 5)  # on_hand 2, cover 2
        p3 = self.product("Sort P3", threshold=20)
        self.stock(p3, 2, 100)  # cover null, suggested 18
        banana = self.product("banana", threshold=10)
        apple = self.product("Apple", threshold=10)
        for p in (banana, apple):
            self.stock(p, 2, 100)  # cover null, suggested 8
        body = self.ok(days=30)
        self.assertEqual(
            self.names(body), ["Sort P2", "Sort P1", "Sort P3", "Apple", "banana"]
        )
        self.assertEqual(self.row(body, p2)["days_of_cover"], 2)
        self.assertEqual(self.row(body, p1)["days_of_cover"], 10)

    def test_counts(self):
        out = self.product(threshold=3)
        self.stock(out, 5, 100)
        self.sell(out, 5, 4)  # on_hand 0 -> listed, out of stock
        est = self.product(threshold=100)
        self.lead_history(est, [100, 97, 93])  # listed, purchase_history
        unlisted = self.product(threshold=1)
        self.lead_history(unlisted, [100, 97, 93])  # on_hand 30 > rp; not counted
        body = self.ok()
        self.assertEqual(
            body["counts"], {"listed": 2, "out_of_stock": 1, "estimated_lead_time": 1}
        )
        self.assertEqual(len(body["rows"]), 2)

    def test_enough_data_requires_three_sales_days(self):
        p = self.product(threshold=1000)
        self.stock(p, 100, 100)
        self.sell(p, 1, 10)
        self.sell(p, 1, 10)  # same day twice -> still one day
        self.sell(p, 1, 9)
        body = self.ok()
        self.assertEqual(self.row(body, p)["sales_days"], 2)
        self.assertIs(body["enough_data"], False)
        self.sell(p, 1, 8)
        body = self.ok()
        self.assertEqual(self.row(body, p)["sales_days"], 3)
        self.assertIs(body["enough_data"], True)


class NoMoneyTests(ReorderBase):
    def test_no_money_keys_anywhere_in_rows(self):
        p = self.product("Money A", supplier=self.supplier)
        self.stock(p, 50, 100)
        self.sell(p, 45, 5)
        q = self.product("Money B", threshold=5)
        self.stock(q, 1, 100)
        for user in (self.admin, self.staff):
            self.client.force_authenticate(user)
            body = self.ok()
            self.assertTrue(body["rows"])
            bad = [k for k in all_keys(body["rows"]) if MONEY_KEY_RE.search(k)]
            self.assertEqual(bad, [])


class QueryCountTests(ReorderBase):
    def build(self, count):
        for _ in range(count):
            p = self.product(threshold=50, supplier=self.supplier)
            self.stock(p, 60, 100)
            self.sell(p, 10, 5)
            self.sell(p, 5, 3)

    def test_query_count_constant(self):
        self.build(2)
        with CaptureQueriesContext(connection) as small:
            body = self.ok()
        self.assertEqual(len(body["rows"]), 2)
        self.build(6)
        with CaptureQueriesContext(connection) as large:
            body = self.ok()
        self.assertEqual(len(body["rows"]), 8)
        self.assertEqual(len(large), len(small))


class ReviewFixTests(ReorderBase):
    def test_default_scope_first_stocked_ignores_non_sellable_warehouse(self):
        p = self.product(threshold=1000)
        self.stock_damaged(p, 5, 300)
        self.stock(p, 100, 20)
        self.sell(p, 21, 1)
        row = self.row(self.ok(), p)
        self.assertEqual(row["effective_days"], 21)
        self.assertEqual(row["avg_daily_sales"], "1.000")
