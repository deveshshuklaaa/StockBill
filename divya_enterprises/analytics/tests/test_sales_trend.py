"""Contract tests for GET /api/analytics/sales-trend/ (see analytics/API.md)."""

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

URL = "/api/analytics/sales-trend/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
QTY_RE = re.compile(r"^-?\d+\.\d{3}$")

# 2026-03-02 is a Monday (asserted in test_fixture_dates_are_as_expected).
MON = datetime.date(2026, 3, 2)


def D(value):
    return Decimal(str(value))


class SalesTrendBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(
            username="trend-admin", password="StrongPass123!", role="admin"
        )
        cls.staff = User.objects.create_user(
            username="trend-staff", password="StrongPass123!", role="staff"
        )
        BusinessProfile.objects.create(
            business_name="Trend Business",
            gstin="27TREND1234A1Z5",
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
            name="Trend Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.customer = Customer.objects.create(
            name="Trend Customer", state_code="27", credit_limit=Decimal("10000000")
        )
        cls.product = Product.objects.create(
            name="Trend Product",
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
                line_items=[{"product": cls.product, "quantity": Decimal("5000"), "rate": Decimal("6.00")}],
                created_by=cls.admin,
                post=True,
            )

    def setUp(self):
        self.client.force_authenticate(self.admin)

    def sale(self, on, qty=10, rate="10.00", warehouse=None, state=Invoice.STATE_POSTED):
        """Create an invoice dated `on`. 10 x 10.00 @18% => taxable 100, tax 18, total 118."""
        with self.at(on):
            invoice = create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                state=state,
                source_warehouse=warehouse,
                line_items=[
                    {
                        "product": self.product,
                        "quantity": Decimal(str(qty)),
                        "rate_charged": Decimal(rate),
                        "tax_rate": Decimal("18.00"),
                    }
                ],
            )
        return invoice

    @staticmethod
    def at(day):
        """Make timezone.now() fall on `day` (invoice_date is immutable once posted)."""
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def credit(self, invoice, qty):
        line = invoice.line_items.get()
        return create_credit_note(
            original_invoice=invoice,
            reason="trend test",
            created_by=self.admin,
            line_items=[
                {"invoice_line_item": line, "product": self.product, "quantity": Decimal(str(qty))}
            ],
        )

    def get(self, **params):
        return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()

    def by_period(self, body):
        return {p["period"]: p for p in body["points"]}


class PermissionTests(SalesTrendBase):
    def test_anonymous_gets_403(self):
        response = APIClient().get(URL, {"from": "2026-03-01", "to": "2026-03-10"})
        # SessionAuthentication is first in DRF settings, so no WWW-Authenticate
        # header is sent and anonymous requests get 403 (as on every route).
        self.assertEqual(response.status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("points", response.json())

    def test_admin_gets_200(self):
        response = self.get(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertEqual(response.status_code, 200)

    def test_fixture_dates_are_as_expected(self):
        self.assertEqual(MON.weekday(), 0)


class SalesBasisTests(SalesTrendBase):
    def test_posted_invoice_values_and_formats(self):
        self.sale(MON)
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        self.assertEqual(body["from"], "2026-03-02")
        self.assertEqual(body["to"], "2026-03-02")
        self.assertEqual(body["granularity"], "day")
        self.assertIsNone(body["warehouse"])
        self.assertIsInstance(body["basis"], str)
        self.assertEqual(len(body["points"]), 1)
        point = body["points"][0]
        self.assertEqual(point["period"], "2026-03-02")
        self.assertEqual(point["revenue"], "118.00")
        self.assertEqual(point["taxable"], "100.00")
        self.assertEqual(point["tax"], "18.00")
        self.assertEqual(point["qty"], "10.000")
        self.assertEqual(point["invoice_count"], 1)
        self.assertEqual(point["credit_notes"], "0.00")
        self.assertEqual(body["totals"], {k: point[k] for k in body["totals"]})

    def test_money_has_two_decimals_and_qty_three(self):
        self.sale(MON)
        self.credit(self.sale(MON + datetime.timedelta(days=1), qty=3), 1)
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-05"})
        for row in body["points"] + [body["totals"]]:
            for key in ("revenue", "taxable", "tax", "credit_notes"):
                self.assertRegex(row[key], MONEY_RE, key)
            self.assertRegex(row["qty"], QTY_RE)
            self.assertIsInstance(row["invoice_count"], int)

    def test_draft_and_cancelled_excluded(self):
        self.sale(MON)
        self.sale(MON, state=Invoice.STATE_DRAFT)
        cancelled = self.sale(MON)
        cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="trend test")
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        point = body["points"][0]
        self.assertEqual(point["invoice_count"], 1)
        self.assertEqual(point["revenue"], "118.00")
        self.assertEqual(point["qty"], "10.000")
        self.assertEqual(body["totals"]["invoice_count"], 1)

    def test_inclusive_date_boundaries(self):
        self.sale(datetime.date(2026, 3, 1))
        self.sale(datetime.date(2026, 3, 3))
        self.sale(datetime.date(2026, 3, 4))
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-03"})
        self.assertEqual(body["totals"]["invoice_count"], 2)

    def test_credit_note_subtracts_in_original_invoice_bucket(self):
        # The credit note is created today, far after the invoice date.
        invoice = self.sale(MON)
        self.credit(invoice, 2)  # 2 x 10 = 20 taxable, 3.60 tax, 23.60 total
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        point = body["points"][0]
        self.assertEqual(point["revenue"], "94.40")
        self.assertEqual(point["taxable"], "80.00")
        self.assertEqual(point["tax"], "14.40")
        self.assertEqual(point["qty"], "8.000")
        self.assertEqual(point["credit_notes"], "23.60")
        self.assertEqual(point["invoice_count"], 1)

        # The credit note's own date (today) must not receive any adjustment.
        today = timezone.localdate()
        later = self.ok(**{"from": str(today), "to": str(today)})
        self.assertEqual(later["totals"]["revenue"], "0.00")
        self.assertEqual(later["totals"]["credit_notes"], "0.00")

    def test_fully_credited_invoice_still_counts_as_invoice(self):
        invoice = self.sale(MON)
        self.credit(invoice, 10)
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        point = body["points"][0]
        self.assertEqual(point["invoice_count"], 1)
        self.assertEqual(point["revenue"], "0.00")
        self.assertEqual(point["qty"], "0.000")
        self.assertEqual(point["credit_notes"], "118.00")

    def test_totals_are_sum_of_points(self):
        self.credit(self.sale(MON), 1)
        self.sale(MON + datetime.timedelta(days=2), qty=4)
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-07"})
        for key in ("revenue", "taxable", "tax", "qty", "credit_notes"):
            self.assertEqual(
                sum(D(p[key]) for p in body["points"]), D(body["totals"][key]), key
            )
        self.assertEqual(
            sum(p["invoice_count"] for p in body["points"]), body["totals"]["invoice_count"]
        )

    def test_reconciles_with_profit_report_taxable_revenue(self):
        self.credit(self.sale(MON), 2)
        self.sale(MON + datetime.timedelta(days=3), qty=5)
        self.sale(datetime.date(2026, 3, 20), qty=7)
        self.sale(MON, state=Invoice.STATE_DRAFT)
        params = {"from": "2026-03-01", "to": "2026-03-31"}
        body = self.ok(**params)
        profit = self.client.get("/api/reports/profit/", params)
        self.assertEqual(profit.status_code, 200)
        self.assertEqual(
            D(body["totals"]["taxable"]), D(profit.json()["taxable_sales_revenue"])
        )
        # 80 + 50 + 70
        self.assertEqual(D(body["totals"]["taxable"]), Decimal("200.00"))

    def test_multiple_credit_notes_on_same_line_not_double_counted(self):
        other = Product.objects.create(
            name="Trend Product 3",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("20.00"),
            cost_price=Decimal("0"),
            tax=self.tax,
            current_stock=0,
        )
        create_purchase(
            supplier=self.supplier,
            warehouse=self.warehouse,
            invoice_date=datetime.date(2025, 1, 1),
            line_items=[{"product": other, "quantity": Decimal("100"), "rate": Decimal("8.00")}],
            created_by=self.admin,
            post=True,
        )
        with self.at(MON):
            invoice = create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                line_items=[
                    {"product": self.product, "quantity": Decimal("10"), "rate_charged": Decimal("10.00"), "tax_rate": Decimal("18.00")},
                    {"product": other, "quantity": Decimal("4"), "rate_charged": Decimal("20.00"), "tax_rate": Decimal("18.00")},
                ],
            )
        line = invoice.line_items.get(product=self.product)
        for qty in (2, 3):
            create_credit_note(
                original_invoice=invoice,
                reason="trend test",
                created_by=self.admin,
                line_items=[
                    {"invoice_line_item": line, "product": self.product, "quantity": Decimal(qty)}
                ],
            )
        params = {"from": "2026-03-02", "to": "2026-03-02"}
        body = self.ok(**params)
        point = body["points"][0]
        # line 1: 100 - 50 taxable; line 2: 80 untouched.
        self.assertEqual(point["revenue"], "153.40")
        self.assertEqual(point["taxable"], "130.00")
        self.assertEqual(point["tax"], "23.40")
        self.assertEqual(point["qty"], "9.000")
        self.assertEqual(point["credit_notes"], "59.00")
        self.assertEqual(point["invoice_count"], 1)
        self.assertEqual(body["totals"], {k: point[k] for k in body["totals"]})
        profit = self.client.get("/api/reports/profit/", params)
        self.assertEqual(profit.status_code, 200)
        self.assertEqual(
            D(body["totals"]["taxable"]), D(profit.json()["taxable_sales_revenue"])
        )


class BucketingTests(SalesTrendBase):
    def test_day_buckets_zero_filled_ascending(self):
        self.sale(datetime.date(2026, 3, 2))
        self.sale(datetime.date(2026, 3, 2))
        self.sale(datetime.date(2026, 3, 5))
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-06", "granularity": "day"})
        periods = [p["period"] for p in body["points"]]
        self.assertEqual(
            periods,
            ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"],
        )
        pts = self.by_period(body)
        self.assertEqual(pts["2026-03-01"]["invoice_count"], 0)
        self.assertEqual(pts["2026-03-01"]["revenue"], "0.00")
        self.assertEqual(pts["2026-03-01"]["qty"], "0.000")
        self.assertEqual(pts["2026-03-01"]["credit_notes"], "0.00")
        self.assertEqual(pts["2026-03-02"]["invoice_count"], 2)
        self.assertEqual(pts["2026-03-02"]["revenue"], "236.00")
        self.assertEqual(pts["2026-03-05"]["invoice_count"], 1)

    def test_invoice_count_is_distinct_invoices(self):
        # Multi-line invoice must count once.
        other = Product.objects.create(
            name="Trend Product 2",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("20.00"),
            cost_price=Decimal("0"),
            tax=self.tax,
            current_stock=0,
        )
        create_purchase(
            supplier=self.supplier,
            warehouse=self.warehouse,
            invoice_date=datetime.date(2025, 1, 1),
            line_items=[{"product": other, "quantity": Decimal("100"), "rate": Decimal("8.00")}],
            created_by=self.admin,
            post=True,
        )
        with self.at(MON):
            create_invoice(
                customer=self.customer,
                created_by=self.admin,
                payment_type="credit",
                line_items=[
                    {"product": self.product, "quantity": Decimal("10"), "rate_charged": Decimal("10.00"), "tax_rate": Decimal("18.00")},
                    {"product": other, "quantity": Decimal("2"), "rate_charged": Decimal("20.00"), "tax_rate": Decimal("18.00")},
                ],
            )
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-02"})
        point = body["points"][0]
        self.assertEqual(point["invoice_count"], 1)
        self.assertEqual(point["qty"], "12.000")
        self.assertEqual(point["taxable"], "140.00")

    def test_week_buckets_start_on_monday(self):
        self.sale(datetime.date(2026, 3, 4))  # Wed, week of 03-02
        self.sale(datetime.date(2026, 3, 8))  # Sun, still week of 03-02
        self.sale(datetime.date(2026, 3, 9))  # Mon, week of 03-09
        body = self.ok(**{"from": "2026-03-04", "to": "2026-03-20", "granularity": "week"})
        self.assertEqual(body["granularity"], "week")
        self.assertEqual(
            [p["period"] for p in body["points"]],
            ["2026-03-02", "2026-03-09", "2026-03-16"],
        )
        for p in body["points"]:
            self.assertEqual(datetime.date.fromisoformat(p["period"]).weekday(), 0)
        pts = self.by_period(body)
        self.assertEqual(pts["2026-03-02"]["invoice_count"], 2)
        self.assertEqual(pts["2026-03-09"]["invoice_count"], 1)
        self.assertEqual(pts["2026-03-16"]["invoice_count"], 0)

    def test_week_bucket_excludes_sales_before_from_in_same_week(self):
        # Contract: points start at the bucket containing `from`. A sale on the
        # Monday before a mid-week `from` falls in that same first bucket's
        # period, but is outside from..to so must not be counted.
        self.sale(datetime.date(2026, 3, 3))
        body = self.ok(**{"from": "2026-03-04", "to": "2026-03-10", "granularity": "week"})
        self.assertEqual(body["points"][0]["period"], "2026-03-02")
        self.assertEqual(body["totals"]["invoice_count"], 0)

    def test_month_buckets_start_on_first(self):
        self.sale(datetime.date(2026, 2, 28))
        self.sale(datetime.date(2026, 3, 1))
        self.sale(datetime.date(2026, 3, 31))
        body = self.ok(**{"from": "2026-01-15", "to": "2026-04-10", "granularity": "month"})
        self.assertEqual(
            [p["period"] for p in body["points"]],
            ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"],
        )
        pts = self.by_period(body)
        self.assertEqual(pts["2026-01-01"]["invoice_count"], 0)
        self.assertEqual(pts["2026-02-01"]["invoice_count"], 1)
        self.assertEqual(pts["2026-03-01"]["invoice_count"], 2)
        self.assertEqual(pts["2026-04-01"]["invoice_count"], 0)

    def test_credit_note_lands_in_original_invoices_week(self):
        self.credit(self.sale(MON), 1)
        self.sale(MON + datetime.timedelta(days=7))
        body = self.ok(**{"from": "2026-03-02", "to": "2026-03-15", "granularity": "week"})
        pts = self.by_period(body)
        self.assertEqual(pts["2026-03-02"]["credit_notes"], "11.80")
        self.assertEqual(pts["2026-03-09"]["credit_notes"], "0.00")
        self.assertEqual(pts["2026-03-09"]["revenue"], "118.00")


class DefaultsTests(SalesTrendBase):
    def test_default_range_is_last_90_days_ending_today(self):
        today = timezone.localdate()
        body = self.ok()
        self.assertEqual(body["to"], today.isoformat())
        self.assertEqual(body["from"], (today - datetime.timedelta(days=89)).isoformat())
        self.assertEqual(body["granularity"], "week")
        self.assertEqual(body["points"][-1]["period"], (today - datetime.timedelta(days=today.weekday())).isoformat())

    def test_default_granularity_short_span_is_day(self):
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertEqual(body["granularity"], "day")
        self.assertEqual(len(body["points"]), 10)
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-31"})
        self.assertEqual(body["granularity"], "day")

    def test_default_granularity_medium_span_is_week(self):
        body = self.ok(**{"from": "2026-01-01", "to": "2026-03-01"})
        self.assertEqual(body["granularity"], "week")

    def test_default_granularity_long_span_is_month(self):
        body = self.ok(**{"from": "2025-01-01", "to": "2025-12-31"})
        self.assertEqual(body["granularity"], "month")
        self.assertEqual(len(body["points"]), 12)

    def test_default_granularity_span_boundaries_are_inclusive(self):
        start = datetime.date(2026, 1, 1)

        def gran(days):
            end = start + datetime.timedelta(days=days - 1)
            return self.ok(**{"from": start.isoformat(), "to": end.isoformat()})["granularity"]

        self.assertEqual(gran(31), "day")
        self.assertEqual(gran(32), "week")
        self.assertEqual(gran(183), "week")
        self.assertEqual(gran(184), "month")

    def test_only_from_uses_today_as_to(self):
        today = timezone.localdate()
        body = self.ok(**{"from": (today - datetime.timedelta(days=5)).isoformat()})
        self.assertEqual(body["to"], today.isoformat())
        self.assertEqual(body["granularity"], "day")

    def test_explicit_granularity_overrides_default(self):
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10", "granularity": "month"})
        self.assertEqual(body["granularity"], "month")
        self.assertEqual([p["period"] for p in body["points"]], ["2026-03-01"])

    def test_day_granularity_allowed_for_moderate_span(self):
        body = self.ok(**{"from": "2026-01-01", "to": "2026-04-10", "granularity": "day"})
        self.assertEqual(len(body["points"]), 100)


class ValidationTests(SalesTrendBase):
    def assert_400(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIn("detail", response.json())
        self.assertIsInstance(response.json()["detail"], str)

    def test_bad_from_format(self):
        self.assert_400(**{"from": "01-03-2026", "to": "2026-03-10"})
        self.assert_400(**{"from": "not-a-date", "to": "2026-03-10"})

    def test_bad_to_format(self):
        self.assert_400(**{"from": "2026-03-01", "to": "2026/03/10"})
        self.assert_400(**{"from": "2026-03-01", "to": "2026-13-40"})

    def test_from_after_to(self):
        self.assert_400(**{"from": "2026-03-10", "to": "2026-03-01"})

    def test_from_equal_to_is_ok(self):
        self.assertEqual(self.get(**{"from": "2026-03-10", "to": "2026-03-10"}).status_code, 200)

    def test_bad_granularity(self):
        self.assert_400(**{"from": "2026-03-01", "to": "2026-03-10", "granularity": "hour"})
        self.assert_400(**{"from": "2026-03-01", "to": "2026-03-10", "granularity": "year"})

    def test_day_granularity_with_span_over_366_days(self):
        self.assert_400(**{"from": "2025-01-01", "to": "2026-03-10", "granularity": "day"})

    def test_day_granularity_366_day_span_ok_367_rejected(self):
        start = datetime.date(2025, 1, 1)
        ok_end = start + datetime.timedelta(days=365)  # 366 days inclusive
        bad_end = start + datetime.timedelta(days=366)  # 367 days inclusive
        self.assertEqual(
            self.get(**{"from": str(start), "to": str(ok_end), "granularity": "day"}).status_code, 200
        )
        self.assertEqual(
            self.get(**{"from": str(start), "to": str(bad_end), "granularity": "day"}).status_code, 400
        )

    def test_long_span_with_week_or_month_is_ok(self):
        for g in ("week", "month"):
            response = self.get(**{"from": "2024-01-01", "to": "2026-03-10", "granularity": g})
            self.assertEqual(response.status_code, 200, g)

    def test_from_before_2000_rejected_and_2000_01_01_accepted(self):
        self.assert_400(**{"from": "1999-12-31", "to": "2000-01-31"})
        response = self.get(**{"from": "2000-01-01", "to": "2000-01-31"})
        self.assertEqual(response.status_code, 200, response.content)

    def test_to_upper_bound_is_today_plus_366(self):
        today = timezone.localdate()
        start = str(today)
        ok_to = today + datetime.timedelta(days=366)
        bad_to = today + datetime.timedelta(days=367)
        response = self.get(**{"from": start, "to": str(ok_to), "granularity": "month"})
        self.assertEqual(response.status_code, 200, response.content)
        self.assert_400(**{"from": start, "to": str(bad_to), "granularity": "month"})

    def test_extreme_dates_week_is_400_not_500(self):
        self.assert_400(**{"from": "0001-01-01", "to": "9999-12-31", "granularity": "week"})

    def test_far_future_to_with_month_is_400(self):
        self.assert_400(**{"from": "2026-03-01", "to": "9999-12-31", "granularity": "month"})

    def test_week_span_3660_days_ok_3661_rejected(self):
        today = timezone.localdate()
        ok_from = today - datetime.timedelta(days=3659)  # 3660 days inclusive
        bad_from = today - datetime.timedelta(days=3660)  # 3661 days inclusive
        self.assertGreaterEqual(ok_from, datetime.date(2000, 1, 1))
        self.assertGreaterEqual(bad_from, datetime.date(2000, 1, 1))
        response = self.get(**{"from": str(ok_from), "to": str(today), "granularity": "week"})
        self.assertEqual(response.status_code, 200, response.content)
        self.assert_400(**{"from": str(bad_from), "to": str(today), "granularity": "week"})

    def test_warehouse_not_an_integer(self):
        self.assert_400(**{"from": "2026-03-01", "to": "2026-03-10", "warehouse": "abc"})

    def test_warehouse_unknown_id(self):
        self.assert_400(**{"from": "2026-03-01", "to": "2026-03-10", "warehouse": "999999"})


class WarehouseFilterTests(SalesTrendBase):
    def setUp(self):
        super().setUp()
        self.null_inv = self.sale(MON, qty=10, warehouse=None)  # taxable 100
        self.second_inv = self.sale(MON, qty=5, warehouse=self.warehouse2)  # taxable 50
        self.assertIsNone(self.null_inv.source_warehouse_id)
        self.assertEqual(self.second_inv.source_warehouse_id, self.warehouse2.pk)
        self.params = {"from": "2026-03-02", "to": "2026-03-02"}

    def test_unfiltered_includes_everything(self):
        body = self.ok(**self.params)
        self.assertIsNone(body["warehouse"])
        self.assertEqual(body["totals"]["invoice_count"], 2)
        self.assertEqual(body["totals"]["taxable"], "150.00")

    def test_default_warehouse_includes_null_source_and_excludes_second(self):
        body = self.ok(warehouse=self.warehouse.pk, **self.params)
        self.assertEqual(
            body["warehouse"], {"id": self.warehouse.pk, "name": self.warehouse.name}
        )
        self.assertEqual(body["totals"]["invoice_count"], 1)
        self.assertEqual(body["totals"]["taxable"], "100.00")
        self.assertEqual(body["totals"]["qty"], "10.000")

    def test_default_warehouse_also_includes_explicit_default_source(self):
        self.sale(MON, qty=1, warehouse=self.warehouse)  # taxable 10
        body = self.ok(warehouse=self.warehouse.pk, **self.params)
        self.assertEqual(body["totals"]["invoice_count"], 2)
        self.assertEqual(body["totals"]["taxable"], "110.00")

    def test_second_warehouse_excludes_null_source(self):
        body = self.ok(warehouse=self.warehouse2.pk, **self.params)
        self.assertEqual(
            body["warehouse"], {"id": self.warehouse2.pk, "name": "Second Store"}
        )
        self.assertEqual(body["totals"]["invoice_count"], 1)
        self.assertEqual(body["totals"]["taxable"], "50.00")
        self.assertEqual(body["totals"]["qty"], "5.000")

    def test_credit_note_follows_original_invoice_warehouse(self):
        self.credit(self.second_inv, 1)  # 10 taxable, 11.80 total
        second = self.ok(warehouse=self.warehouse2.pk, **self.params)
        self.assertEqual(second["totals"]["taxable"], "40.00")
        self.assertEqual(second["totals"]["credit_notes"], "11.80")
        default = self.ok(warehouse=self.warehouse.pk, **self.params)
        self.assertEqual(default["totals"]["taxable"], "100.00")
        self.assertEqual(default["totals"]["credit_notes"], "0.00")


class EnoughDataTests(SalesTrendBase):
    def test_false_with_no_sales(self):
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertIs(body["enough_data"], False)
        self.assertEqual(body["totals"]["invoice_count"], 0)
        self.assertEqual(body["totals"]["revenue"], "0.00")

    def test_false_with_sales_in_one_bucket(self):
        self.sale(MON)
        self.sale(MON)
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertIs(body["enough_data"], False)

    def test_true_with_sales_in_two_buckets(self):
        self.sale(MON)
        self.sale(MON + datetime.timedelta(days=1))
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10"})
        self.assertIs(body["enough_data"], True)

    def test_same_sales_in_one_week_bucket_is_not_enough(self):
        self.sale(MON)
        self.sale(MON + datetime.timedelta(days=1))
        body = self.ok(**{"from": "2026-03-01", "to": "2026-03-10", "granularity": "week"})
        self.assertIs(body["enough_data"], False)
