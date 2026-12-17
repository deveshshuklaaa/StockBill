"""Contract tests for GET /api/analytics/dead-stock/ (see analytics/API.md)."""

import datetime
import re
from decimal import ROUND_HALF_UP, Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from billing.models import BusinessProfile, Invoice
from billing.services import cancel_invoice, create_invoice
from customers.models import Customer
from inventory.models import InventoryBalance, StockLedger, Product, Supplier, TaxRate, Warehouse
from inventory.purchase_services import create_purchase
from inventory.services import adjust_inventory
from inventory.services import get_damaged_warehouse, get_default_warehouse

User = get_user_model()

URL = "/api/analytics/dead-stock/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
QTY_RE = re.compile(r"^-?\d+\.\d{3}$")


def D(value):
    return Decimal(str(value))


class DeadStockBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="ds-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="ds-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="DS Business",
            gstin="27DSBUS1234A1Z5",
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
            name="DS Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.customer = Customer.objects.create(name="DS Customer", state_code="27")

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

    def product(self, name=None):
        self._n += 1
        return Product.objects.create(
            name=name or f"DS Product {self._n:02d}",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("20.00"),
            cost_price=Decimal("0"),
            tax=self.tax,
            current_stock=0,
        )

    def stock(self, product, qty, days_ago, rate="10.00", warehouse=None):
        day = self.ago(days_ago)
        with self.at(day):
            create_purchase(
                supplier=self.supplier,
                warehouse=warehouse or self.main,
                invoice_date=day,
                line_items=[{"product": product, "quantity": Decimal(qty), "rate": Decimal(rate)}],
                created_by=self.admin,
                post=True,
            )

    def stock_damaged(self, product, qty, days_ago):
        # Purchases cannot be received into non-sellable warehouses, so use an
        # inventory adjustment (average_cost stays 0 there).
        with self.at(self.ago(days_ago)):
            adjust_inventory(
                product=product,
                quantity_delta=Decimal(qty),
                movement_type=StockLedger.STOCK_ADJUSTMENT_IN,
                created_by=self.admin,
                reason="ds test",
                warehouse=self.damaged,
            )

    def sell(self, product, qty, days_ago, state=Invoice.STATE_POSTED, warehouse=None):
        with self.at(self.ago(days_ago)):
            return create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                state=state,
                source_warehouse=warehouse,
                line_items=[
                    {
                        "product": product,
                        "quantity": Decimal(qty),
                        "rate_charged": Decimal("20.00"),
                        "tax_rate": Decimal("18.00"),
                    }
                ],
            )

    def value_of(self, product, warehouses=None):
        balances = InventoryBalance.objects.filter(product=product)
        if warehouses is not None:
            balances = balances.filter(warehouse__in=warehouses)
        return sum((b.quantity_on_hand * b.average_cost for b in balances), Decimal("0"))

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


class PermissionTests(DeadStockBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get()
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("rows", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get().status_code, 200)


class ValidationTests(DeadStockBase):
    def test_invalid_days_is_400_with_detail(self):
        for value in ("6", "731", "abc", "0", "-1", "30.5"):
            response = self.get(days=value)
            self.assertEqual(response.status_code, 400, value)
            self.assertIsInstance(response.json()["detail"], str)

    def test_days_bounds_accepted(self):
        self.assertEqual(self.ok(days=7)["days"], 7)
        self.assertEqual(self.ok(days=730)["days"], 730)

    def test_default_days_is_90(self):
        self.assertEqual(self.ok()["days"], 90)

    def test_warehouse_not_an_integer(self):
        self.assertEqual(self.get(warehouse="abc").status_code, 400)
        self.assertIsInstance(self.get(warehouse="abc").json()["detail"], str)

    def test_warehouse_unknown_id(self):
        self.assertEqual(self.get(warehouse="999999").status_code, 400)


class ShapeTests(DeadStockBase):
    def test_empty_response(self):
        body = self.ok()
        self.assertEqual(body["as_of"], self.today.isoformat())
        self.assertIsNone(body["warehouse"])
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["totals"]["count"], 0)
        self.assertEqual(body["totals"]["stock_value"], "0.00")
        self.assertIsNone(body["totals"]["share_pct"])
        self.assertIn("Products without warehouse balances are not included.", body["notes"])

    def test_row_shape_and_formats(self):
        p = self.product("Shape Widget")
        self.stock(p, 12, 200)
        body = self.ok()
        row = self.row(body, p)
        self.assertEqual(row["product"], {"id": p.pk, "name": "Shape Widget", "category": None})
        self.assertRegex(row["qty_on_hand"], QTY_RE)
        self.assertEqual(row["qty_on_hand"], "12.000")
        self.assertRegex(row["stock_value"], MONEY_RE)
        self.assertIsNone(row["last_sold"])
        self.assertIsNone(row["days_since_sale"])
        self.assertEqual(row["stocked_since"], self.ago(200).isoformat())
        for key in ("stock_value", "inventory_value"):
            self.assertRegex(body["totals"][key], MONEY_RE)
        self.assertIsInstance(body["totals"]["count"], int)
        self.assertIsInstance(body["notes"], list)
        self.assertTrue(body["notes"])


class DeadDefinitionTests(DeadStockBase):
    def test_never_sold_old_stock_is_dead(self):
        p = self.product()
        self.stock(p, 10, 200)
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertIsNone(row["last_sold"])
        self.assertIsNone(row["days_since_sale"])

    def test_sold_long_ago_is_dead_with_last_sold(self):
        p = self.product()
        self.stock(p, 10, 300)
        self.sell(p, 2, 150)
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertEqual(row["qty_on_hand"], "8.000")
        self.assertEqual(row["last_sold"], self.ago(150).isoformat())
        self.assertEqual(row["days_since_sale"], 150)
        self.assertEqual(row["stocked_since"], self.ago(300).isoformat())

    def test_recently_sold_product_excluded(self):
        p = self.product()
        self.stock(p, 10, 300)
        self.sell(p, 1, 10)
        self.assertIsNone(self.row(self.ok(), p))

    def test_recent_sale_wins_over_old_sale(self):
        p = self.product()
        self.stock(p, 10, 300)
        self.sell(p, 1, 200)
        self.sell(p, 1, 10)
        self.assertIsNone(self.row(self.ok(), p))

    def test_recently_stocked_product_is_too_new(self):
        p = self.product()
        self.stock(p, 10, 20)
        self.assertIsNone(self.row(self.ok(), p))

    def test_sold_out_product_excluded(self):
        p = self.product()
        self.stock(p, 5, 300)
        self.sell(p, 5, 200)
        self.assertIsNone(self.row(self.ok(), p))

    def test_product_without_balance_rows_ignored(self):
        p = self.product()
        self.assertIsNone(self.row(self.ok(), p))

    def test_last_sold_boundary(self):
        # Dead = no sale in the last `days` days (today - days + 1 .. today), so a sale
        # exactly on today - days is dead and one a day later is not.
        on_cutoff, inside = self.product(), self.product()
        for p in (on_cutoff, inside):
            self.stock(p, 10, 300)
        self.sell(on_cutoff, 1, 90)
        self.sell(inside, 1, 89)
        body = self.ok(days=90)
        self.assertIsNotNone(self.row(body, on_cutoff))
        self.assertIsNone(self.row(body, inside))

    def test_stocked_since_boundary(self):
        # stocked_since must be on or before today - days.
        on_cutoff, after_cutoff = self.product(), self.product()
        self.stock(on_cutoff, 10, 90)
        self.stock(after_cutoff, 10, 89)
        body = self.ok(days=90)
        self.assertIsNotNone(self.row(body, on_cutoff))
        self.assertIsNone(self.row(body, after_cutoff))

    def test_days_parameter_changes_result(self):
        p = self.product()
        self.stock(p, 10, 100)
        self.sell(p, 1, 40)
        self.assertIsNone(self.row(self.ok(days=90), p))
        self.assertIsNotNone(self.row(self.ok(days=30), p))

    def test_stocked_since_is_earliest_ledger_entry(self):
        p = self.product()
        self.stock(p, 5, 250)
        self.stock(p, 5, 120)
        self.assertEqual(self.row(self.ok(), p)["stocked_since"], self.ago(250).isoformat())

    def test_draft_invoice_does_not_count_as_sale(self):
        p = self.product()
        self.stock(p, 10, 300)
        self.sell(p, 1, 5, state=Invoice.STATE_DRAFT)
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertIsNone(row["last_sold"])

    def test_cancelled_invoice_does_not_count_as_sale(self):
        p = self.product()
        self.stock(p, 10, 300)
        invoice = self.sell(p, 1, 5)
        cancel_invoice(invoice_id=invoice.pk, cancelled_by=self.admin, reason="ds test")
        row = self.row(self.ok(), p)
        self.assertIsNotNone(row)
        self.assertIsNone(row["last_sold"])
        self.assertEqual(row["qty_on_hand"], "10.000")


class ValueAndTotalsTests(DeadStockBase):
    def test_stock_value_is_qty_times_average_cost(self):
        p = self.product()
        self.stock(p, 10, 200, rate="12.50")
        row = self.row(self.ok(), p)
        expected = self.value_of(p)
        self.assertGreater(InventoryBalance.objects.get(product=p).average_cost, 0)
        self.assertGreater(expected, 0)
        self.assertEqual(D(row["stock_value"]), expected.quantize(Decimal("0.01")))
        balance = InventoryBalance.objects.get(product=p, warehouse=self.main)
        self.assertEqual(
            D(row["stock_value"]), (balance.quantity_on_hand * balance.average_cost).quantize(Decimal("0.01"))
        )

    def test_stock_value_sums_across_sellable_warehouses(self):
        p = self.product()
        self.stock(p, 10, 200, rate="10.00", warehouse=self.main)
        self.stock(p, 4, 200, rate="20.00", warehouse=self.second)
        row = self.row(self.ok(), p)
        self.assertEqual(row["qty_on_hand"], "14.000")
        self.assertEqual(
            D(row["stock_value"]),
            self.value_of(p, [self.main, self.second]).quantize(Decimal("0.01")),
        )

    def test_sorted_by_stock_value_descending(self):
        small, big, mid = self.product("S small"), self.product("S big"), self.product("S mid")
        self.stock(small, 1, 200)
        self.stock(big, 100, 200)
        self.stock(mid, 10, 200)
        body = self.ok()
        self.assertEqual(self.names(body), ["S big", "S mid", "S small"])
        values = [D(r["stock_value"]) for r in body["rows"]]
        self.assertEqual(values, sorted(values, reverse=True))

    def test_totals_count_value_inventory_and_share(self):
        dead1, dead2, live = self.product(), self.product(), self.product()
        self.stock(dead1, 10, 200)
        self.stock(dead2, 5, 200)
        self.stock(live, 15, 200)
        self.sell(live, 1, 3)  # sold recently -> alive
        body = self.ok()
        dead_value = self.value_of(dead1) + self.value_of(dead2)
        inventory = dead_value + self.value_of(live)
        self.assertEqual(body["totals"]["count"], 2)
        self.assertEqual(len(body["rows"]), 2)
        self.assertEqual(D(body["totals"]["stock_value"]), dead_value.quantize(Decimal("0.01")))
        self.assertEqual(D(body["totals"]["inventory_value"]), inventory.quantize(Decimal("0.01")))
        self.assertEqual(
            D(body["totals"]["stock_value"]),
            sum(D(r["stock_value"]) for r in body["rows"]),
        )
        share = (dead_value / inventory * 100).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
        self.assertEqual(body["totals"]["share_pct"], str(share))

    def test_share_is_null_when_no_inventory(self):
        self.assertIsNone(self.ok()["totals"]["share_pct"])

    def test_share_is_zero_when_inventory_exists_but_none_dead(self):
        p = self.product()
        self.stock(p, 10, 200)
        self.sell(p, 1, 2)
        body = self.ok()
        self.assertEqual(body["totals"]["count"], 0)
        self.assertGreater(D(body["totals"]["inventory_value"]), 0)
        self.assertEqual(D(body["totals"]["share_pct"]), Decimal("0"))

    def test_inventory_value_includes_too_new_products(self):
        old, new = self.product(), self.product()
        self.stock(old, 10, 200)
        self.stock(new, 10, 5)
        body = self.ok()
        self.assertEqual(
            D(body["totals"]["inventory_value"]),
            (self.value_of(old) + self.value_of(new)).quantize(Decimal("0.01")),
        )
        self.assertEqual(D(body["totals"]["stock_value"]), self.value_of(old).quantize(Decimal("0.01")))


class WarehouseScopeTests(DeadStockBase):
    def test_default_scope_ignores_non_sellable_warehouse(self):
        only_damaged, mixed = self.product(), self.product()
        self.stock_damaged(only_damaged, 10, 200)
        self.stock(mixed, 10, 200, warehouse=self.main)
        self.stock_damaged(mixed, 7, 200)
        body = self.ok()
        self.assertIsNone(self.row(body, only_damaged))
        row = self.row(body, mixed)
        self.assertEqual(row["qty_on_hand"], "10.000")
        self.assertEqual(
            D(row["stock_value"]), self.value_of(mixed, [self.main]).quantize(Decimal("0.01"))
        )
        self.assertEqual(
            D(body["totals"]["inventory_value"]),
            self.value_of(mixed, [self.main]).quantize(Decimal("0.01")),
        )

    def test_explicit_non_sellable_warehouse_is_included(self):
        p = self.product()
        self.stock_damaged(p, 10, 200)
        self.stock(p, 3, 200, warehouse=self.main)
        body = self.ok(warehouse=self.damaged.pk)
        self.assertEqual(body["warehouse"]["id"], self.damaged.pk)
        row = self.row(body, p)
        self.assertEqual(row["qty_on_hand"], "10.000")

    def test_explicit_warehouse_restricts_quantity_value_and_inventory(self):
        p = self.product()
        self.stock(p, 10, 200, rate="10.00", warehouse=self.main)
        self.stock(p, 4, 200, rate="20.00", warehouse=self.second)
        body = self.ok(warehouse=self.second.pk)
        row = self.row(body, p)
        self.assertEqual(row["qty_on_hand"], "4.000")
        second_value = self.value_of(p, [self.second]).quantize(Decimal("0.01"))
        self.assertEqual(D(row["stock_value"]), second_value)
        self.assertEqual(D(body["totals"]["inventory_value"]), second_value)

    def test_warehouse_filter_applies_to_sales_and_stocked_since(self):
        # Sold recently from MAIN only; the same product is dead in SECOND.
        p = self.product()
        self.stock(p, 10, 200, warehouse=self.main)
        self.stock(p, 10, 200, warehouse=self.second)
        self.sell(p, 1, 5, warehouse=self.main)
        self.assertIsNone(self.row(self.ok(warehouse=self.main.pk), p))
        self.assertIsNotNone(self.row(self.ok(warehouse=self.second.pk), p))

    def test_stocked_since_uses_warehouse_filter(self):
        p = self.product()
        self.stock(p, 10, 300, warehouse=self.main)
        self.stock(p, 10, 10, warehouse=self.second)  # new in SECOND
        self.assertIsNotNone(self.row(self.ok(warehouse=self.main.pk), p))
        self.assertIsNone(self.row(self.ok(warehouse=self.second.pk), p))

    def test_null_source_invoice_counts_for_default_warehouse(self):
        p = self.product()
        self.stock(p, 10, 200, warehouse=self.main)
        self.sell(p, 1, 5, warehouse=None)  # null source = default warehouse
        self.assertIsNone(self.row(self.ok(warehouse=self.main.pk), p))


class ReviewFixTests(DeadStockBase):
    def test_default_scope_dates_stock_from_sellable_warehouses_only(self):
        # an old Damaged-only movement must not make newly bought sellable stock look old
        p = self.product()
        self.stock_damaged(p, 5, 300)
        self.stock(p, 10, 20, warehouse=self.main)
        self.assertIsNone(self.row(self.ok(days=90), p))
