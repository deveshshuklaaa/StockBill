"""Contract tests for GET /api/analytics/customers/rfm/ (see analytics/API.md, Phase 2).

All dates are relative to a fixed TODAY so windows are deterministic: both invoice dating and
the request itself run with django.utils.timezone.now patched to TODAY.

Sales are made with a 0% tax rate so the taxable value (the RFM "value") equals the rate
charged and the expected figures can be read straight off the fixtures.
"""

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
from billing.services import cancel_invoice, create_credit_note, create_invoice
from customers.models import Customer
from inventory.models import Product, Supplier, TaxRate
from inventory.purchase_services import create_purchase
from inventory.services import get_default_warehouse

User = get_user_model()

URL = "/api/analytics/customers/rfm/"
MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")
TODAY = datetime.date(2026, 12, 17)
SEGMENT_KEYS = {"champion", "regular", "at_risk", "occasional", "dormant"}


def ago(days):
    return TODAY - datetime.timedelta(days=days)


class RfmBase(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user(username="rfm-admin", password="StrongPass123!", role="admin")
        cls.staff = User.objects.create_user(username="rfm-staff", password="StrongPass123!", role="staff")
        BusinessProfile.objects.create(
            business_name="RFM Business",
            gstin="27RFMBUS1234A1Z5",
            registered_address="Shop 1, Main Road, Mumbai",
            state="Maharashtra",
            state_code="27",
            round_off_invoice_total=False,
        )
        cls.tax0, _ = TaxRate.objects.get_or_create(name="GST 0%", defaults={"rate": Decimal("0.00")})
        cls.supplier = Supplier.objects.create(
            name="RFM Supplier", gstin="27AAACA1234A1Z5", state="Maharashtra", state_code="27"
        )
        cls.product = Product.objects.create(
            name="RFM Product",
            base_unit=Product.UNIT_PIECE,
            unit_type=Product.UNIT_PIECE,
            unit_conversion_factor=1,
            default_price=Decimal("10.00"),
            cost_price=Decimal("0"),
            tax=cls.tax0,
            current_stock=0,
        )
        create_purchase(
            supplier=cls.supplier,
            warehouse=get_default_warehouse(),
            invoice_date=datetime.date(2024, 1, 1),
            line_items=[{"product": cls.product, "quantity": Decimal("100000"), "rate": Decimal("1.00")}],
            created_by=cls.admin,
            post=True,
        )

    def setUp(self):
        self.client.force_authenticate(self.admin)
        self._n = 0

    # ---- fixtures ---------------------------------------------------------------------
    @staticmethod
    def at(day):
        moment = timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))
        return mock.patch("django.utils.timezone.now", return_value=moment)

    def customer(self, name, **kw):
        return Customer.objects.create(name=name, state_code="27", credit_limit=Decimal("10000000"), **kw)

    def sale(self, customer, days_ago, amount=100, state=Invoice.STATE_POSTED, payment_type="cash"):
        with self.at(ago(days_ago)):
            return create_invoice(
                customer=customer,
                created_by=self.admin,
                payment_type=payment_type,
                state=state,
                line_items=[
                    {
                        "product": self.product,
                        "quantity": Decimal("1"),
                        "rate_charged": Decimal(str(amount)),
                        "tax_rate": Decimal("0.00"),
                    }
                ],
            )

    def orders(self, customer, n, last_ago, amount=100):
        """n POSTED invoices; the most recent on last_ago, the rest on consecutive earlier days."""
        return [self.sale(customer, last_ago + j, amount) for j in range(n)]

    def credit(self, invoice, qty=1):
        line = invoice.line_items.get()
        with self.at(TODAY):
            return create_credit_note(
                original_invoice=invoice,
                reason="rfm test",
                created_by=self.admin,
                line_items=[
                    {"invoice_line_item": line, "product": line.product, "quantity": Decimal(str(qty))}
                ],
            )

    def get(self, **params):
        with self.at(TODAY):
            return self.client.get(URL, params)

    def ok(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()

    def by_name(self, body):
        return {r["customer"]["name"]: r for r in body["rows"]}

    def scores(self, body):
        return {n: (r["r"], r["f"], r["m"]) for n, r in self.by_name(body).items()}

    def aligned(self, count=5, base=0):
        """Customer Ck (k=1..count): k orders of 100, last purchase base+10*(6-k) days ago.
        Every metric ranks identically: C5 is best on r, f and m."""
        for k in range(1, count + 1):
            self.orders(self.customer(f"C{k}"), k, base + 10 * (6 - k))

    def permuted(self):
        """Axes deliberately disagree.
        Ck has k orders (f = k); last purchase 10k days ago (r = 6-k).
        monetary = k * amount[k] = 300, 200, 1500, 800, 2000 -> m = 2, 1, 4, 3, 5.
        (r,f,m): C1 (5,1,2)  C2 (4,2,1)  C3 (3,3,4)  C4 (2,4,3)  C5 (1,5,5)."""
        amounts = {1: 300, 2: 100, 3: 500, 4: 200, 5: 400}
        for k in range(1, 6):
            self.orders(self.customer(f"C{k}"), k, 10 * k, amounts[k])


class PermissionTests(RfmBase):
    def test_anonymous_gets_403(self):
        self.assertEqual(APIClient().get(URL).status_code, 403)

    def test_staff_gets_403(self):
        self.client.force_authenticate(self.staff)
        response = self.get()
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("rows", response.json())

    def test_admin_gets_200(self):
        self.assertEqual(self.get().status_code, 200)


class EnvelopeTests(RfmBase):
    def test_empty_shop(self):
        body = self.ok()
        self.assertEqual(body["as_of"], "2026-12-17")
        self.assertEqual(body["days"], 365)
        self.assertEqual(body["rows"], [])
        self.assertEqual(body["segments"], {k: 0 for k in SEGMENT_KEYS})
        self.assertEqual(body["totals"], {"customers": 0})
        self.assertIs(body["enough_data"], False)

    def test_row_shape_and_formats(self):
        c = self.customer("Shape Co")
        self.sale(c, 7, 250)
        self.sale(c, 20, 150)
        body = self.ok()
        (row,) = body["rows"]
        self.assertEqual(row["customer"], {"id": c.pk, "name": "Shape Co"})
        self.assertEqual(row["last_purchase"], ago(7).isoformat())
        self.assertEqual(row["recency_days"], 7)
        self.assertEqual(row["frequency"], 2)
        self.assertEqual(row["monetary"], "400.00")
        self.assertRegex(row["monetary"], MONEY_RE)
        for key in ("r", "f", "m"):
            self.assertIsInstance(row[key], int)
        self.assertIn(row["segment"], SEGMENT_KEYS)
        self.assertEqual(body["totals"], {"customers": 1})

    def test_days_echoed(self):
        self.assertEqual(self.ok(days=90)["days"], 90)
        self.assertEqual(self.ok(days=730)["days"], 730)

    def test_segments_has_all_five_keys_even_when_zero(self):
        self.orders(self.customer("Buyer"), 1, 5)
        body = self.ok()
        self.assertEqual(set(body["segments"]), SEGMENT_KEYS)
        self.assertEqual(sum(body["segments"].values()), body["totals"]["customers"])


class ScoreMathTests(RfmBase):
    def test_five_distinct_values_score_1_to_5_and_recency_is_inverted(self):
        self.aligned(5)
        scores = self.scores(self.ok())
        # C5 is the most recent, most frequent, highest spender.
        self.assertEqual(
            scores,
            {"C1": (1, 1, 1), "C2": (2, 2, 2), "C3": (3, 3, 3), "C4": (4, 4, 4), "C5": (5, 5, 5)},
        )

    def test_axes_are_scored_independently(self):
        self.permuted()
        self.assertEqual(
            self.scores(self.ok()),
            {"C1": (5, 1, 2), "C2": (4, 2, 1), "C3": (3, 3, 4), "C4": (2, 4, 3), "C5": (1, 5, 5)},
        )

    def test_older_last_purchase_gets_lower_r(self):
        old = self.customer("Old")
        new = self.customer("New")
        self.sale(old, 60)
        self.sale(new, 5)
        scores = self.scores(self.ok())
        # n=2: worse=0, equal=1 -> p=.25 -> 2 ; worse=1, equal=1 -> p=.75 -> 4.
        self.assertEqual(scores["Old"][0], 2)
        self.assertEqual(scores["New"][0], 4)

    def test_all_tie_everyone_gets_3(self):
        for name in ("A", "B", "C"):
            self.sale(self.customer(name), 10, 100)
        self.assertEqual(self.scores(self.ok()), {"A": (3, 3, 3), "B": (3, 3, 3), "C": (3, 3, 3)})

    def test_single_customer_gets_3(self):
        self.sale(self.customer("Solo"), 10, 100)
        body = self.ok()
        self.assertEqual(self.scores(body), {"Solo": (3, 3, 3)})
        self.assertEqual(body["segments"]["regular"], 1)

    def test_tie_pair_shares_a_score(self):
        # frequency 1,2,2,3 (amount 100 each, so monetary 100,200,200,300)
        for name, n in (("T1", 1), ("T2a", 2), ("T2b", 2), ("T3", 3)):
            self.orders(self.customer(name), n, 10)
        scores = self.scores(self.ok())
        # p = 1/8 -> 1 ; (1+1)/4 = .5 -> 3 ; (3+.5)/4 = .875 -> 5
        self.assertEqual([scores[n][1] for n in ("T1", "T2a", "T2b", "T3")], [1, 3, 3, 5])
        self.assertEqual([scores[n][2] for n in ("T1", "T2a", "T2b", "T3")], [1, 3, 3, 5])
        self.assertEqual({scores[n][0] for n in scores}, {3})  # recency all tie

    def test_fully_credited_customer_has_zero_monetary_and_lowest_m(self):
        a, b, c = self.customer("Keeps"), self.customer("Mid"), self.customer("Credited")
        self.sale(a, 10, 1000)
        self.sale(b, 10, 500)
        self.credit(self.sale(c, 10, 800))
        body = self.ok()
        rows = self.by_name(body)
        self.assertEqual(rows["Credited"]["monetary"], "0.00")
        self.assertEqual(rows["Credited"]["m"], 1)
        self.assertEqual(rows["Mid"]["m"], 3)
        self.assertEqual(rows["Keeps"]["m"], 5)
        # A fully credited invoice still counts as an order.
        self.assertEqual(rows["Credited"]["frequency"], 1)


class WindowAndBasisTests(RfmBase):
    def test_window_boundary_days_in_and_out(self):
        c = self.customer("Edge")
        self.sale(c, 0)  # today
        self.sale(c, 364)  # first day of the 365-day window
        self.sale(c, 365)  # one day outside
        row = self.by_name(self.ok())["Edge"]
        self.assertEqual(row["frequency"], 2)
        self.assertEqual(row["monetary"], "200.00")

    def test_window_boundary_with_days_90(self):
        c = self.customer("Edge90")
        self.sale(c, 89)  # inside [today-89, today]
        self.sale(c, 90)  # outside
        self.sale(c, 300)
        body = self.ok(days=90)
        row = self.by_name(body)["Edge90"]
        self.assertEqual(row["frequency"], 1)
        self.assertEqual(row["monetary"], "100.00")
        wide = self.by_name(self.ok(days=365))["Edge90"]
        self.assertEqual(wide["frequency"], 3)

    def test_window_boundary_with_days_730(self):
        c = self.customer("Edge730")
        self.sale(c, 729)
        self.sale(c, 730)
        self.assertEqual(self.by_name(self.ok(days=730))["Edge730"]["frequency"], 1)

    def test_recency_uses_all_time_last_purchase_outside_window(self):
        c = self.customer("Old Timer")
        self.sale(c, 400, 900)
        body = self.ok()
        row = self.by_name(body)["Old Timer"]
        self.assertEqual(row["recency_days"], 400)
        self.assertEqual(row["last_purchase"], ago(400).isoformat())
        self.assertEqual(row["frequency"], 0)
        self.assertEqual(row["monetary"], "0.00")
        self.assertEqual(row["segment"], "dormant")

    def test_recency_ignores_window_even_when_days_is_small(self):
        c = self.customer("Mid Timer")
        self.sale(c, 150)
        row = self.by_name(self.ok(days=90))["Mid Timer"]
        self.assertEqual(row["recency_days"], 150)
        self.assertEqual(row["frequency"], 0)

    def test_draft_and_cancelled_excluded(self):
        c = self.customer("Mixed")
        self.sale(c, 30, 100)
        self.sale(c, 1, 5000, state=Invoice.STATE_DRAFT)
        cancelled = self.sale(c, 2, 7000)
        with self.at(TODAY):
            cancel_invoice(invoice_id=cancelled.pk, cancelled_by=self.admin, reason="rfm test")
        row = self.by_name(self.ok())["Mixed"]
        self.assertEqual(row["frequency"], 1)
        self.assertEqual(row["monetary"], "100.00")
        self.assertEqual(row["recency_days"], 30)
        self.assertEqual(row["last_purchase"], ago(30).isoformat())

    def test_customer_with_only_draft_or_cancelled_is_not_scored(self):
        d = self.customer("Draft Only")
        self.sale(d, 3, 100, state=Invoice.STATE_DRAFT)
        x = self.customer("Cancelled Only")
        inv = self.sale(x, 3, 100)
        with self.at(TODAY):
            cancel_invoice(invoice_id=inv.pk, cancelled_by=self.admin, reason="rfm test")
        self.customer("Never Bought")
        self.sale(self.customer("Real"), 3, 100)
        body = self.ok()
        self.assertEqual(list(self.by_name(body)), ["Real"])
        self.assertEqual(body["totals"], {"customers": 1})

    def test_credit_note_reduces_monetary_but_not_frequency(self):
        c = self.customer("Partial")
        inv = self.sale(c, 10, 1000)
        self.sale(c, 5, 500)
        self.credit(inv, 1)  # the full 1000
        row = self.by_name(self.ok())["Partial"]
        self.assertEqual(row["monetary"], "500.00")
        self.assertEqual(row["frequency"], 2)

    def test_credit_note_applies_to_original_invoice_period(self):
        # The old invoice is outside the window, so crediting it today must not reduce
        # the in-window monetary figure.
        c = self.customer("Old Credit")
        old = self.sale(c, 400, 1000)
        self.sale(c, 10, 500)
        self.credit(old, 1)
        row = self.by_name(self.ok())["Old Credit"]
        self.assertEqual(row["monetary"], "500.00")
        self.assertEqual(row["frequency"], 1)

    def test_walk_in_and_archived_customers_excluded(self):
        keep = self.customer("Keep")
        self.sale(keep, 5)
        gone = self.customer("Archived")
        self.sale(gone, 5, 99999)
        gone.is_active = False
        gone.save(update_fields=["is_active"])
        with self.at(ago(5)):
            create_invoice(
                customer=None,
                created_by=self.admin,
                payment_type="cash",
                line_items=[
                    {
                        "product": self.product,
                        "quantity": Decimal("1"),
                        "rate_charged": Decimal("77777"),
                        "tax_rate": Decimal("0.00"),
                    }
                ],
            )
        body = self.ok()
        self.assertEqual(list(self.by_name(body)), ["Keep"])
        self.assertEqual(body["totals"], {"customers": 1})
        # n = 1, so the lone customer scores 3 everywhere; excluded customers don't shift ranks.
        self.assertEqual(self.scores(body), {"Keep": (3, 3, 3)})


class SegmentTests(RfmBase):
    def segments_of(self, body):
        return {n: r["segment"] for n, r in self.by_name(body).items()}

    def test_aligned_champion_regular_occasional(self):
        self.aligned(5)
        body = self.ok()
        self.assertEqual(
            self.segments_of(body),
            {"C5": "champion", "C4": "champion", "C3": "regular", "C2": "occasional", "C1": "occasional"},
        )
        self.assertEqual(
            body["segments"], {"champion": 2, "regular": 1, "at_risk": 0, "occasional": 2, "dormant": 0}
        )

    def test_at_risk_via_frequency(self):
        self.permuted()
        # C4 (r2,f4,m3): r<=2 and f>=4 ; C5 (r1,f5,m5).
        segs = self.segments_of(self.ok())
        self.assertEqual(segs["C4"], "at_risk")
        self.assertEqual(segs["C5"], "at_risk")
        # C3 (3,3,4): regular. C1 (5,1,2), C2 (4,2,1): occasional.
        self.assertEqual(segs["C3"], "regular")
        self.assertEqual(segs["C1"], "occasional")
        self.assertEqual(segs["C2"], "occasional")

    def test_at_risk_via_monetary_only(self):
        # f = 1..5 for P1,P2,P4,P5,P3 ; r by age ; P3 has f=3 but the biggest spend.
        spec = [  # name, n_orders, last_ago, amount
            ("P1", 1, 10, 100),
            ("P2", 2, 20, 100),
            ("P4", 4, 30, 100),
            ("P5", 5, 40, 100),
            ("P3", 3, 50, 10000),
        ]
        for name, n, last, amount in spec:
            self.orders(self.customer(name), n, last, amount)
        body = self.ok()
        self.assertEqual(
            self.scores(body),
            {"P1": (5, 1, 1), "P2": (4, 2, 2), "P4": (3, 4, 3), "P5": (2, 5, 4), "P3": (1, 3, 5)},
        )
        self.assertEqual(
            self.segments_of(body),
            {"P1": "occasional", "P2": "occasional", "P4": "regular", "P5": "at_risk", "P3": "at_risk"},
        )
        self.assertEqual(
            body["segments"], {"champion": 0, "regular": 1, "at_risk": 2, "occasional": 2, "dormant": 0}
        )

    def test_dormant_boundary_180_not_dormant_181_dormant(self):
        a, b = self.customer("At180"), self.customer("At181")
        self.sale(a, 180)
        self.sale(b, 181)
        segs = self.segments_of(self.ok())
        self.assertNotEqual(segs["At180"], "dormant")
        self.assertEqual(segs["At181"], "dormant")

    def test_dormant_beats_at_risk(self):
        # D: recency 200 (r=1), f and m best -> would be at_risk, but dormant wins.
        d = self.customer("Dorm")
        self.orders(d, 10, 200, 1000)
        self.sale(self.customer("E1"), 1, 10)
        self.sale(self.customer("E2"), 2, 10)
        body = self.ok()
        row = self.by_name(body)["Dorm"]
        self.assertEqual((row["r"], row["f"], row["m"]), (1, 5, 5))
        self.assertEqual(row["segment"], "dormant")

    def test_dormant_beats_champion_and_regular(self):
        self.aligned(5, base=200)  # every last purchase is 210..250 days ago
        body = self.ok()
        self.assertEqual({r["segment"] for r in body["rows"]}, {"dormant"})
        self.assertEqual(body["segments"]["dormant"], 5)
        self.assertEqual(self.scores(body)["C5"], (5, 5, 5))  # would otherwise be champion

    def test_single_dormant_customer_with_neutral_scores(self):
        self.sale(self.customer("Solo Dorm"), 200)
        row = self.ok()["rows"][0]
        self.assertEqual((row["r"], row["f"], row["m"]), (3, 3, 3))
        self.assertEqual(row["segment"], "dormant")  # not "regular"


class SortTests(RfmBase):
    def test_segment_order_then_monetary_desc(self):
        self.aligned(5)
        names = [r["customer"]["name"] for r in self.ok()["rows"]]
        # champions C5 (500), C4 (400); regular C3; occasional C2 (200), C1 (100)
        self.assertEqual(names, ["C5", "C4", "C3", "C2", "C1"])

    def test_at_risk_ranks_between_regular_and_occasional(self):
        for name, n, last, amount in [
            ("P1", 1, 10, 100),
            ("P2", 2, 20, 100),
            ("P4", 4, 30, 100),
            ("P5", 5, 40, 100),
            ("P3", 3, 50, 10000),
        ]:
            self.orders(self.customer(name), n, last, amount)
        names = [r["customer"]["name"] for r in self.ok()["rows"]]
        # regular P4; at_risk P3 (30000) then P5 (500); occasional P2 (200), P1 (100)
        self.assertEqual(names, ["P4", "P3", "P5", "P2", "P1"])

    def test_dormant_sorts_last_regardless_of_monetary(self):
        self.orders(self.customer("Big Dormant"), 3, 200, 9999)
        self.sale(self.customer("Small Active"), 1, 10)
        names = [r["customer"]["name"] for r in self.ok()["rows"]]
        self.assertEqual(names, ["Small Active", "Big Dormant"])

    def test_name_breaks_monetary_ties(self):
        for name in ("Charlie", "Alpha", "Bravo"):
            self.sale(self.customer(name), 10, 100)
        names = [r["customer"]["name"] for r in self.ok()["rows"]]
        self.assertEqual(names, ["Alpha", "Bravo", "Charlie"])


class EnoughDataTests(RfmBase):
    def test_false_at_four_customers_but_rows_returned(self):
        self.aligned(4)
        body = self.ok()
        self.assertIs(body["enough_data"], False)
        self.assertEqual(len(body["rows"]), 4)

    def test_true_at_five_customers(self):
        self.aligned(5)
        self.assertIs(self.ok()["enough_data"], True)

    def test_unscored_customers_do_not_count_toward_five(self):
        self.aligned(4)
        gone = self.customer("Archived")
        self.sale(gone, 5)
        gone.is_active = False
        gone.save(update_fields=["is_active"])
        self.customer("Never Bought")
        self.assertIs(self.ok()["enough_data"], False)


class ParamTests(RfmBase):
    def assert_400(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 400, params)
        self.assertIsInstance(response.json()["detail"], str)

    def test_default_days_is_365(self):
        c = self.customer("Default")
        self.sale(c, 364)
        self.sale(c, 365)
        body = self.ok()
        self.assertEqual(body["days"], 365)
        self.assertEqual(self.by_name(body)["Default"]["frequency"], 1)

    def test_bounds_inclusive(self):
        self.assertEqual(self.get(days=90).status_code, 200)
        self.assertEqual(self.get(days=730).status_code, 200)

    def test_out_of_range(self):
        for value in ("89", "731", "0", "-5", "100000"):
            self.assert_400(days=value)

    def test_empty_and_non_integer(self):
        for value in ("", "abc", "12.5", " "):
            self.assert_400(days=value)


class QueryCountTests(RfmBase):
    def test_query_count_is_constant_in_number_of_customers(self):
        for i in range(3):
            self.orders(self.customer(f"Few {i}"), 2, 10 + i)
        with CaptureQueriesContext(connection) as ctx:
            body = self.ok()
        self.assertEqual(len(body["rows"]), 3)
        baseline = len(ctx)

        for i in range(6):
            self.orders(self.customer(f"More {i}"), 2, 20 + i)
        with self.assertNumQueries(baseline):
            body = self.ok()
        self.assertEqual(len(body["rows"]), 9)


class FutureDatedInvoiceTests(RfmBase):
    def test_invoice_dated_after_today_gives_zero_recency_not_negative(self):
        c = self.customer("Future")
        self.sale(c, -1)  # dated tomorrow
        row = self.by_name(self.ok())["Future"]
        self.assertEqual(row["recency_days"], 0)
