"""Contract tests for GET /api/analytics/anomalies/ (see analytics/API.md, Phase 3).

"Today" is pinned by patching ``django.utils.timezone.now``. Products are 18% GST
pieces; ``rate_charged`` is per base unit, so a line's unit rate is
``taxable / (quantity * conversion_factor)``.
"""

import datetime
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APITestCase

from billing.models import BusinessProfile, Invoice, InvoiceLineItem
from billing.services import cancel_invoice, create_invoice
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

TODAY = datetime.date(2026, 6, 15)
EN = "–"
YEAR_AGO = 364


class AnomalyBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(username="an-admin", password="StrongPass123!", role="admin")
        cls.staff = User.objects.create_user(username="an-staff", password="StrongPass123!", role="staff")
        BusinessProfile.objects.create(
            business_name="AN Business",
            gstin="27ARBUS1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax, _ = TaxRate.objects.get_or_create(name="GST 18%", defaults={"rate": Decimal("18.00")})
        cls.warehouse = get_default_warehouse()
        cls.supplier = Supplier.objects.create(
            name="AN Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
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

    def product(self, name=None):
        self._n += 1
        p = Product.objects.create(
            name=name or f"AN Product {self._n}",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("50.00"),
            cost_price=Decimal("0"),
            tax=self.tax,
            current_stock=0,
        )
        create_purchase(
            supplier=self.supplier,
            warehouse=self.warehouse,
            invoice_date=datetime.date(2024, 1, 1),
            line_items=[{"product": p, "quantity": Decimal("100000"), "rate": Decimal("1.00")}],
            created_by=self.admin,
            post=True,
        )
        return p

    def cust(self, name=None):
        self._n += 1
        return Customer.objects.create(name=name or f"AN Customer {self._n}", state_code="27")

    @staticmethod
    def line(product, rate, qty=1, cf=1, discount=0):
        return {
            "product": product,
            "quantity": Decimal(str(qty)),
            "rate_charged": Decimal(str(rate)),
            "tax_rate": Decimal("18.00"),
            "conversion_factor": Decimal(str(cf)),
            "discount_amount": Decimal(str(discount)),
        }

    def inv(self, lines, days_ago, customer=None, state=Invoice.STATE_POSTED, cancel=False):
        with self.at(self.ago(days_ago)):
            invoice = create_invoice(
                customer=customer,
                created_by=self.admin,
                payment_type="credit" if customer else "cash",
                state=state,
                line_items=lines,
            )
            if cancel:
                cancel_invoice(invoice_id=invoice.pk, cancelled_by=self.admin, reason="an test")
        return invoice

    def rates(self, product, rates, days_ago, qty=1, **kw):
        """One invoice (walk-in) with one line per rate."""
        return self.inv([self.line(product, r, qty=qty) for r in rates], days_ago, **kw)

    # ---- requests -------------------------------------------------------
    url = staticmethod(lambda: reverse("analytics-anomalies"))

    def window(self, **extra):
        params = {"from": self.ago(29).isoformat(), "to": self.today.isoformat()}
        params.update(extra)
        return params

    def get(self, params=None):
        with self.at(self.today):
            return self.client.get(self.url(), self.window() if params is None else params)

    def ok(self, **extra):
        response = self.get(self.window(**extra))
        self.assertEqual(response.status_code, 200, getattr(response, "content", None))
        return response.json()

    @staticmethod
    def of(data, kind):
        return [f for f in data["flags"] if f["type"] == kind]

    # standard price scenario: baseline 47,49,50,50,51,53 + window outlier 40
    def price_scenario(self, outlier=40, outlier_days=5, product=None):
        p = product or self.product("Widget")
        self.rates(p, [47, 49, 50, 50, 51, 53], 40)
        self.rates(p, [outlier], outlier_days)
        return p


class PermissionTests(AnomalyBase):
    def test_anonymous_is_403(self):
        self.client.force_authenticate(None)
        self.assertEqual(self.get().status_code, 403)

    def test_staff_is_403(self):
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.get().status_code, 403)

    def test_admin_is_200(self):
        self.assertEqual(self.get().status_code, 200)


class ShapeAndEmptyTests(AnomalyBase):
    def test_empty_db(self):
        data = self.ok()
        self.assertEqual(data["flags"], [])
        self.assertEqual(data["counts"], {"price": 0, "quantity": 0, "order_size": 0, "total": 0})
        self.assertEqual(data["checked"], {"lines": 0, "invoices": 0})
        self.assertFalse(data["enough_data"])
        self.assertIsNone(data["type"])

    def test_default_window_and_sensitivity_echo(self):
        response = self.get({})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["from"], self.ago(29).isoformat())
        self.assertEqual(data["to"], self.today.isoformat())
        self.assertEqual(data["sensitivity"], "3.0")

    def test_enough_data_true_with_five_baseline_lines(self):
        p = self.product()
        self.rates(p, [50] * 5, 40)
        self.assertTrue(self.ok()["enough_data"])

    def test_enough_data_false_with_four_lines(self):
        p = self.product()
        self.rates(p, [50] * 4, 40)
        self.assertFalse(self.ok()["enough_data"])

    def test_enough_data_true_with_five_customer_invoices(self):
        p, c = self.product(), self.cust()
        for d in range(40, 45):
            self.inv([self.line(p, 100, qty=1)], d, customer=c)
        # only 5 invoices, lines are on 5 distinct invoices of one product (5 lines) too;
        # customer path is covered by the order_size tests, here just assert true.
        self.assertTrue(self.ok()["enough_data"])


class PriceTests(AnomalyBase):
    def test_low_price_flag_values_and_reason(self):
        p = self.price_scenario()
        data = self.ok()
        flags = self.of(data, "price")
        self.assertEqual(len(flags), 1)
        f = flags[0]
        self.assertEqual(f["direction"], "low")
        self.assertEqual(f["value"], "40.00")
        self.assertEqual(
            f["usual"], {"median": "50.00", "q1": "48.00", "q3": "50.50", "baseline_count": 7}
        )
        self.assertEqual(f["score"], "0.2")
        self.assertEqual(
            f["reason"],
            f"Sold at ₹40.00 per piece; usually ₹50.00 (₹48.00{EN}₹50.50 typical).",
        )
        self.assertEqual(f["product"], {"id": p.pk, "name": "Widget", "unit": "piece"})
        self.assertIsNone(f["customer"])
        line = InvoiceLineItem.objects.get(pk=f["line_id"])
        self.assertEqual(f["invoice"]["id"], line.invoice_id)
        self.assertEqual(f["invoice"]["date"], self.ago(5).isoformat())
        self.assertEqual(f["invoice"]["number"], line.invoice.invoice_number)
        self.assertEqual(data["counts"]["price"], 1)
        self.assertEqual(data["counts"]["total"], 1)
        self.assertTrue(data["enough_data"])

    def test_high_price_direction(self):
        self.price_scenario(outlier=70)
        flags = self.of(self.ok(), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["direction"], "high")
        self.assertEqual(flags[0]["value"], "70.00")

    def test_customer_is_reported(self):
        p, c = self.product(), self.cust("Acme Traders")
        self.rates(p, [47, 49, 50, 50, 51, 53], 40)
        self.inv([self.line(p, 40)], 5, customer=c)
        f = self.of(self.ok(type="price"), "price")[0]
        self.assertEqual(f["customer"], {"id": c.pk, "name": "Acme Traders"})

    def test_paise_noise_on_fixed_price_not_flagged(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        self.rates(p, ["50.20"], 5)
        self.assertEqual(self.of(self.ok(), "price"), [])

    def test_fixed_price_real_deviation_flagged_with_score(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        self.rates(p, [60], 5)
        flags = self.of(self.ok(), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["direction"], "high")
        self.assertEqual(flags[0]["score"], "2.0")  # |60-50|/50*10
        self.assertEqual(flags[0]["usual"]["q1"], "50.00")
        self.assertEqual(flags[0]["usual"]["q3"], "50.00")
        self.assertEqual(
            flags[0]["reason"], "Sold at ₹60.00 per piece; usually ₹50.00 (always ₹50.00 before)."
        )

    def test_baseline_threshold_includes_flagged_line_itself(self):
        p = self.product()
        self.rates(p, [50] * 3, 40)
        self.rates(p, [60], 5)  # 4 lines total -> too few
        self.assertEqual(self.of(self.ok(), "price"), [])
        q = self.product()
        self.rates(q, [50] * 4, 40)
        self.rates(q, [60], 5)  # exactly 5 lines -> allowed
        flags = self.of(self.ok(), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["usual"]["baseline_count"], 5)

    def test_discount_lowers_unit_rate(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        # 2 x 50 less 20 discount -> taxable 80 -> 40 per unit
        self.inv([self.line(p, 50, qty=2, discount=20)], 5)
        flags = self.of(self.ok(type="price"), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["value"], "40.00")
        self.assertEqual(flags[0]["direction"], "low")

    def test_conversion_factor_uses_per_base_unit_rate(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        # 2 cartons of 12 at 50 per base unit: taxable 1200, unit rate 50 -> fine
        self.inv([self.line(p, 50, qty=2, cf=12)], 5)
        self.assertEqual(self.of(self.ok(type="price"), "price"), [])
        # 1 carton of 12 at 40 per base unit -> unit rate 40 -> flagged
        self.inv([self.line(p, 40, qty=1, cf=12)], 4)
        flags = self.of(self.ok(type="price"), "price")
        self.assertEqual([f["value"] for f in flags], ["40.00"])

    def test_draft_outlier_not_flagged_and_not_checked(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        self.rates(p, [90], 5, state=Invoice.STATE_DRAFT)
        data = self.ok()
        self.assertEqual(data["flags"], [])
        self.assertEqual(data["checked"], {"lines": 0, "invoices": 0})

    def test_cancelled_outlier_not_flagged(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        self.rates(p, [90], 5, cancel=True)
        data = self.ok()
        self.assertEqual(data["flags"], [])
        self.assertEqual(data["checked"]["lines"], 0)

    def test_draft_and_cancelled_excluded_from_baseline(self):
        p = self.product()
        self.rates(p, [50] * 4, 40)
        self.rates(p, [50] * 3, 41, state=Invoice.STATE_DRAFT)
        self.rates(p, [50] * 3, 42, cancel=True)
        self.rates(p, [60], 5)
        flags = self.of(self.ok(), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["usual"]["baseline_count"], 5)

    def test_outlier_outside_range_not_flagged(self):
        p = self.product()
        self.rates(p, [50] * 6, 40)
        self.rates(p, [90], 30)  # one day before the window starts
        data = self.ok()
        self.assertEqual(data["flags"], [])
        self.assertEqual(data["checked"]["lines"], 0)

    def test_baseline_includes_lines_outside_range(self):
        p = self.product()
        self.rates(p, [50] * 4, 100)  # well before the window but within a year
        self.rates(p, [60], 5)
        flags = self.of(self.ok(), "price")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["usual"]["baseline_count"], 5)

    def test_baseline_window_is_to_minus_364(self):
        p = self.product()
        self.rates(p, [50] * 4, YEAR_AGO)  # exactly to-364: included
        self.rates(p, [60], 5)
        self.assertEqual(len(self.of(self.ok(), "price")), 1)
        q = self.product()
        self.rates(q, [50] * 4, YEAR_AGO + 1)  # to-365: excluded
        self.rates(q, [60], 5)
        flags = [f for f in self.of(self.ok(), "price") if f["product"]["id"] == q.pk]
        self.assertEqual(flags, [])


class QuantityTests(AnomalyBase):
    def test_high_spike_flagged(self):
        p = self.product()
        self.inv([self.line(p, 10, qty=q) for q in (4, 5, 5, 5, 6, 5)], 40)
        self.inv([self.line(p, 10, qty=60)], 5)
        flags = self.of(self.ok(), "quantity")
        self.assertEqual(len(flags), 1)
        f = flags[0]
        self.assertEqual(f["direction"], "high")
        self.assertEqual(f["value"], "60.000")
        self.assertEqual(
            f["usual"], {"median": "5.000", "q1": "5.000", "q3": "5.500", "baseline_count": 7}
        )
        self.assertEqual(f["score"], "106.0")  # (60 - 7) / 0.5
        self.assertTrue(f["reason"].startswith("60 piece in one line; usually 5 (5"), f["reason"])
        self.assertEqual(f["product"]["unit"], "piece")
        self.assertIsNotNone(f["line_id"])

    def test_low_quantity_never_flagged(self):
        p = self.product()
        self.rates(p, [10] * 6, 40, qty=50)
        self.inv([self.line(p, 10, qty=1)], 5)
        self.assertEqual(self.of(self.ok(), "quantity"), [])

    def test_must_be_three_times_median(self):
        p = self.product()
        self.rates(p, [10] * 6, 40, qty=10)
        self.inv([self.line(p, 10, qty=25)], 5)  # above fence (10) but < 30
        self.assertEqual(self.of(self.ok(), "quantity"), [])
        self.inv([self.line(p, 10, qty=40)], 4)  # >= 3x median even with 25 in baseline
        flags = self.of(self.ok(), "quantity")
        self.assertEqual([f["value"] for f in flags], ["40.000"])

    def test_exactly_three_times_median_flagged(self):
        p = self.product()
        self.rates(p, [10] * 6, 40, qty=10)
        self.inv([self.line(p, 10, qty=30)], 5)
        self.assertEqual(len(self.of(self.ok(), "quantity")), 1)

    def test_quantity_is_in_base_units(self):
        p = self.product()
        self.rates(p, [10] * 6, 40, qty=1)
        self.inv([self.line(p, 10, qty=1, cf=12)], 5)  # 12 base units
        flags = self.of(self.ok(), "quantity")
        self.assertEqual([f["value"] for f in flags], ["12.000"])


class OrderSizeTests(AnomalyBase):
    BASE_QTYS = (95, 98, 100, 102, 105)  # taxable 9,500 .. 10,500 at rate 100

    def baseline(self, customer, product, extra=()):
        for i, q in enumerate(self.BASE_QTYS + tuple(extra)):
            self.inv([self.line(product, 100, qty=q)], 40 + i, customer=customer)

    def test_high_bill_flagged(self):
        p, c = self.product(), self.cust("Big Buyer")
        self.baseline(c, p)
        big = self.inv([self.line(p, 100, qty=500)], 3, customer=c)
        flags = self.of(self.ok(), "order_size")
        self.assertEqual(len(flags), 1)
        f = flags[0]
        self.assertEqual(f["direction"], "high")
        self.assertEqual(f["value"], "50000.00")
        self.assertEqual(
            f["usual"], {"median": "10100.00", "q1": "9850.00", "q3": "10425.00", "baseline_count": 6}
        )
        self.assertEqual(f["score"], "65.8")
        self.assertEqual(
            f["reason"],
            f"Bill of ₹50,000.00; this customer usually spends ₹10,100.00 "
            f"(₹9,850.00{EN}₹10,425.00 typical).",
        )
        self.assertEqual(f["customer"], {"id": c.pk, "name": "Big Buyer"})
        self.assertEqual(f["invoice"]["id"], big.pk)
        self.assertIsNone(f["product"])
        self.assertIsNone(f["line_id"])

    def test_low_bill_flagged(self):
        p, c = self.product(), self.cust()
        self.baseline(c, p)
        self.inv([self.line(p, 100, qty=30)], 3, customer=c)
        flags = self.of(self.ok(), "order_size")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["direction"], "low")
        self.assertEqual(flags[0]["value"], "3000.00")
        self.assertEqual(flags[0]["score"], "8.4")

    def test_outside_fence_but_not_double_not_flagged(self):
        p, c = self.product(), self.cust()
        self.baseline(c, p)
        self.inv([self.line(p, 100, qty=150)], 3, customer=c)  # 15,000 > fence 12,150 but < 2x median
        self.assertEqual(self.of(self.ok(), "order_size"), [])

    def test_walk_in_never_flagged(self):
        p = self.product()
        for i, q in enumerate((95, 98, 100, 102, 105)):
            self.inv([self.line(p, 100, qty=q)], 40 + i)
        self.inv([self.line(p, 100, qty=500)], 3)
        self.assertEqual(self.of(self.ok(), "order_size"), [])

    def test_baseline_threshold_includes_the_bill_itself(self):
        p, c = self.product(), self.cust()
        for i, q in enumerate((98, 100, 100)):
            self.inv([self.line(p, 100, qty=q)], 40 + i, customer=c)
        self.inv([self.line(p, 100, qty=500)], 3, customer=c)  # 4 invoices
        self.assertEqual(self.of(self.ok(), "order_size"), [])
        d = self.cust()
        for i, q in enumerate((98, 100, 100, 102)):
            self.inv([self.line(p, 100, qty=q)], 40 + i, customer=d)
        self.inv([self.line(p, 100, qty=500)], 3, customer=d)  # 5 invoices
        flags = [f for f in self.of(self.ok(), "order_size") if f["customer"]["id"] == d.pk]
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["usual"]["baseline_count"], 5)

    def test_draft_and_cancelled_ignored(self):
        p, c = self.product(), self.cust()
        self.baseline(c, p)
        self.inv([self.line(p, 100, qty=500)], 3, customer=c, state=Invoice.STATE_DRAFT)
        self.inv([self.line(p, 100, qty=500)], 2, customer=c, cancel=True)
        data = self.ok()
        self.assertEqual(self.of(data, "order_size"), [])
        self.assertEqual(data["checked"]["invoices"], 0)

    def test_bill_outside_range_not_flagged_but_in_baseline(self):
        p, c = self.product(), self.cust()
        self.baseline(c, p)
        self.inv([self.line(p, 100, qty=90)], 35, customer=c)  # outside window
        self.assertEqual(self.of(self.ok(), "order_size"), [])
        # But the old bills count: a window bill of 50,000 now has 7 baseline invoices.
        self.inv([self.line(p, 100, qty=500)], 3, customer=c)
        flags = self.of(self.ok(), "order_size")
        self.assertEqual(len(flags), 1)
        self.assertEqual(flags[0]["usual"]["baseline_count"], 7)


class SensitivityAndFilterTests(AnomalyBase):
    def test_sensitivity_changes_flags(self):
        self.price_scenario()  # low fence: 48 - k * 2.5
        self.assertEqual(len(self.of(self.ok(sensitivity="1.0"), "price")), 1)
        self.assertEqual(len(self.of(self.ok(), "price")), 1)  # 3.0 -> fence 40.5
        data = self.ok(sensitivity="5.0")  # fence 35.5
        self.assertEqual(self.of(data, "price"), [])
        self.assertEqual(data["sensitivity"], "5.0")

    def mixed(self):
        p, c = self.product("P-mixed"), self.cust("Mixed Customer")
        for i, q in enumerate((95, 98, 100, 102, 105)):
            self.inv([self.line(p, 100, qty=q)], 40 + i, customer=c)
        self.inv([self.line(p, 100, qty=500)], 3, customer=c)  # quantity + order_size
        q_ = self.product("Q-mixed")
        self.rates(q_, [47, 49, 50, 50, 51, 53], 40)
        self.rates(q_, [50], 6)
        self.rates(q_, [40], 5)  # price
        return p, c, q_

    def test_all_types(self):
        self.mixed()
        data = self.ok()
        self.assertEqual(data["counts"], {"price": 1, "quantity": 1, "order_size": 1, "total": 3})
        self.assertEqual({f["type"] for f in data["flags"]}, {"price", "quantity", "order_size"})
        self.assertEqual(data["checked"], {"lines": 3, "invoices": 3})
        self.assertIsNone(data["type"])

    def test_type_filter_only_returns_that_type_counts_cover_all(self):
        self.mixed()
        for kind in ("price", "quantity", "order_size"):
            data = self.ok(type=kind)
            self.assertEqual(data["type"], kind)
            self.assertEqual([f["type"] for f in data["flags"]], [kind])
            self.assertEqual(
                data["counts"], {"price": 1, "quantity": 1, "order_size": 1, "total": 3}
            )
            self.assertEqual(data["checked"], {"lines": 3, "invoices": 3})

    def test_sort_order_date_desc_then_score_desc(self):
        a = self.product("A-prod")
        b = self.product("B-prod")
        c = self.product("C-prod")
        for p in (a, b, c):
            self.rates(p, [50] * 6, 40)
        self.rates(a, [60], 3)  # score 2.0
        self.rates(b, [100], 3)  # score 10.0
        self.rates(c, [60], 5)  # older
        flags = self.ok()["flags"]
        self.assertEqual([f["product"]["name"] for f in flags], ["B-prod", "A-prod", "C-prod"])
        self.assertEqual([f["score"] for f in flags], ["10.0", "2.0", "2.0"])

    def test_cap_at_200_counts_cover_all(self):
        p = self.product()
        base = self.rates(p, [50], 40)
        win = self.rates(p, [100], 3)
        tmpl_base = base.line_items.get()
        tmpl_win = win.line_items.get()

        def clones(tmpl, invoice, n):
            rows = []
            for _ in range(n):
                row = InvoiceLineItem(
                    **{
                        f.attname: getattr(tmpl, f.attname)
                        for f in InvoiceLineItem._meta.concrete_fields
                        if f.name not in ("id", "created_at")
                    }
                )
                row.invoice = invoice
                rows.append(row)
            InvoiceLineItem.objects.bulk_create(rows)

        clones(tmpl_base, base, 999)
        clones(tmpl_win, win, 200)
        data = self.ok(type="price")
        self.assertEqual(data["counts"]["price"], 201)
        self.assertEqual(data["counts"]["total"], 201)
        self.assertEqual(len(data["flags"]), 200)
        self.assertEqual(len({f["line_id"] for f in data["flags"]}), 200)
        self.assertEqual(data["checked"]["lines"], 201)


class ValidationTests(AnomalyBase):
    def assert_400(self, **params):
        response = self.get(params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIn("detail", response.json())

    def test_bad_dates(self):
        self.assert_400(**{"from": "garbage"})
        self.assert_400(**{"to": "2026-13-40"})
        self.assert_400(**{"from": "15/06/2026"})

    def test_from_after_to(self):
        self.assert_400(**{"from": "2026-06-10", "to": "2026-06-09"})

    def test_out_of_bounds_dates(self):
        self.assert_400(**{"from": "1999-12-31", "to": "2000-01-05"})
        far = (self.today + datetime.timedelta(days=367)).isoformat()
        self.assert_400(**{"from": far, "to": far})

    def test_span_limit(self):
        to = self.today
        self.assert_400(**{"from": (to - datetime.timedelta(days=366)).isoformat(), "to": to.isoformat()})
        ok = self.get({"from": (to - datetime.timedelta(days=365)).isoformat(), "to": to.isoformat()})
        self.assertEqual(ok.status_code, 200)

    def test_bad_sensitivity(self):
        for bad in ("abc", "0.5", "0.99", "6", "5.01", "nan", "inf", "-1"):
            self.assert_400(sensitivity=bad)

    def test_sensitivity_bounds_ok(self):
        for good in ("1", "1.0", "2.5", "5.0"):
            self.assertEqual(self.get(self.window(sensitivity=good)).status_code, 200, good)

    def test_unknown_type(self):
        self.assert_400(type="bogus")
        self.assert_400(type="PRICE")


class QueryBudgetTests(AnomalyBase):
    def count_queries(self):
        with self.at(self.today), CaptureQueriesContext(connection) as ctx:
            response = self.client.get(self.url(), self.window())
        self.assertEqual(response.status_code, 200)
        return len(ctx), response.json()

    def test_constant_query_count(self):
        self.price_scenario()
        small, data_small = self.count_queries()
        self.assertEqual(len(data_small["flags"]), 1)

        for i in range(3):
            p = self.price_scenario(outlier=90, product=self.product(f"Extra {i}"))
            c = self.cust()
            for d in range(5):
                self.inv([self.line(p, 90, qty=10 + d)], 40 + d, customer=c)
            self.inv([self.line(p, 90, qty=300)], 4, customer=c)
        large, data_large = self.count_queries()
        self.assertGreater(len(data_large["flags"]), 3)
        self.assertEqual(small, large)


class ZeroMedianTests(AnomalyBase):
    def test_order_size_needs_a_positive_median(self):
        p, c = self.product(), self.cust("Free Samples")
        for i in range(5):
            self.inv([self.line(p, 0, qty=1)], 40 + i, customer=c)
        self.inv([self.line(p, 100, qty=1)], 3, customer=c)
        self.assertEqual(self.of(self.ok(), "order_size"), [])
