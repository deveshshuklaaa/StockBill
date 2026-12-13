"""Seed a fictional demo dataset (Demo Distributors) for public testing.

Goes through the real services: opening stock via create_opening_stock,
invoices via billing.services.create_invoice (tax, snapshots and the gapless
invoice number are all computed there). Masters are get_or_create, so they
are idempotent; invoices are added on every run, so run it once on a fresh DB.

Guards: --confirm is required, and the command refuses to run when any
invoice already exists unless --force is given, so it never touches real data.

To spread invoices over the last ~45 days, the clock (django.utils.timezone.now)
is pinned to each invoice's day while the service runs; the service still
stamps the date, number and payment date itself.
"""

import random
from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from billing.models import BusinessProfile, Invoice
from billing.services import create_invoice
from customers.models import Customer
from inventory.models import OpeningStock, Product, TaxRate
from inventory.opening_stock_services import create_opening_stock
from inventory.services import get_default_warehouse

DEMO_USERNAME = "demo"
DEMO_PASSWORD = "Demo@2026"
DAYS_BACK = 45
INVOICE_COUNT = 28
SELLER_STATE, SELLER_STATE_CODE = "Maharashtra", "27"

_GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def gstin_with_checksum(first14):
    """Append the standard GSTIN check character to a 14-character body."""
    total = 0
    for index, char in enumerate(first14):
        product = _GSTIN_CHARS.index(char) * (2 if index % 2 else 1)
        total += product // 36 + product % 36
    return first14 + _GSTIN_CHARS[(36 - total % 36) % 36]


SELLER_GSTIN = gstin_with_checksum("27AAACD1234D1Z")

# name, hsn, gst %, mrp, cost, default (pre-tax) price, opening qty, low-stock threshold
PRODUCTS = [
    ("Sunrise Basmati Rice 5 kg", "10063020", 5, "640.00", "480.00", "540.00", 120, 20),
    ("Golden Harvest Atta 10 kg", "11010000", 5, "520.00", "395.00", "445.00", 100, 20),
    ("Kesar Toor Dal 1 kg", "07136000", 5, "185.00", "138.00", "158.00", 150, 25),
    ("Nirmal Refined Sunflower Oil 1 L", "15121910", 5, "165.00", "124.00", "141.00", 200, 30),
    ("Shakti Sugar 1 kg", "17019990", 5, "52.00", "40.00", "45.00", 14, 25),
    ("Morning Glory Tea 500 g", "09024020", 5, "275.00", "205.00", "235.00", 90, 15),
    ("Crunchy Bites Cream Biscuits 100 g", "19053100", 18, "30.00", "20.00", "24.00", 400, 60),
    ("Choco Swirl Cookies 200 g", "19053100", 18, "60.00", "41.00", "48.00", 240, 40),
    ("Spice Route Masala Noodles 70 g", "19023010", 18, "14.00", "9.50", "11.20", 600, 100),
    ("Fresh Mint Toothpaste 150 g", "33061020", 18, "110.00", "74.00", "88.00", 160, 25),
    ("Aqua Clean Detergent Powder 1 kg", "34022090", 18, "135.00", "92.00", "108.00", 18, 30),
    ("Rosewood Bath Soap 4x100 g", "34011190", 18, "160.00", "108.00", "128.00", 130, 20),
    ("Tangy Tomato Ketchup 500 g", "21032000", 12, "125.00", "88.00", "104.00", 110, 20),
    ("Pure Cow Ghee 500 ml", "04059020", 12, "340.00", "260.00", "295.00", 9, 15),
    ("Fruit Fusion Mixed Jam 500 g", "20079910", 12, "175.00", "122.00", "146.00", 80, 15),
]

# name, type, gstin body (14 chars) or None, state, state code, city/pincode, opening balance
CUSTOMERS = [
    ("Shree Ganesh Traders", "B2B", "27ABCPS4821K1Z", "Maharashtra", "27", ("Pune", "411002"), "12500.00"),
    ("Om Sai Kirana Wholesale", "B2B", "27AAHFO7712M1Z", "Maharashtra", "27", ("Nashik", "422001"), "0"),
    ("Mahalaxmi Super Mart", "B2B", "27BCDPM5530Q1Z", "Maharashtra", "27", ("Mumbai", "400067"), "8200.00"),
    ("Patil Provision Stores", "B2B", "27CQRPP9043L1Z", "Maharashtra", "27", ("Kolhapur", "416002"), "0"),
    ("Sahyadri Retail LLP", "B2B", "27AAKFS3307B1Z", "Maharashtra", "27", ("Thane", "400601"), "0"),
    ("Navkar Distributors", "B2B", "24AAJFN6618C1Z", "Gujarat", "24", ("Surat", "395003"), "0"),
    ("Krishna Agencies", "B2B", "24BKMPK2294D1Z", "Gujarat", "24", ("Vadodara", "390001"), "5400.00"),
    ("Anand General Store", "B2C", None, "Maharashtra", "27", ("Pune", "411030"), "0"),
    ("Joshi Kirana", "B2C", None, "Maharashtra", "27", ("Nagpur", "440010"), "0"),
    ("Deshmukh Medical & General", "B2C", None, "Maharashtra", "27", ("Aurangabad", "431001"), "0"),
    ("Sai Krupa Stores", "B2C", None, "Maharashtra", "27", ("Satara", "415001"), "0"),
    ("New Bharat Provision", "B2C", None, "Maharashtra", "27", ("Mumbai", "400053"), "0"),
    ("Gupta Daily Needs", "B2C", None, "Maharashtra", "27", ("Pune", "411014"), "0"),
    ("Kulkarni Family Mart", "B2C", None, "Maharashtra", "27", ("Solapur", "413001"), "0"),
    ("Hari Om Stores", "B2C", None, "Maharashtra", "27", ("Ahmednagar", "414001"), "0"),
    ("Pawar Kirana Corner", "B2C", None, "Maharashtra", "27", ("Sangli", "416416"), "0"),
    ("Shah Grocery Point", "B2C", None, "Gujarat", "24", ("Ahmedabad", "380009"), "0"),
    ("Mehta Daily Bazaar", "B2C", None, "Gujarat", "24", ("Rajkot", "360001"), "0"),
]


def _pinned_clock(day, minute_offset=0):
    moment = timezone.make_aware(datetime.combine(day, time(10, 0)) + timedelta(minutes=minute_offset))
    return mock.patch("django.utils.timezone.now", return_value=moment)


class Command(BaseCommand):
    help = "Seed a fictional demo dataset (Demo Distributors). Requires --confirm; refuses if invoices exist unless --force."

    def add_arguments(self, parser):
        parser.add_argument("--confirm", action="store_true", help="Required: confirm you want demo data in this database.")
        parser.add_argument("--force", action="store_true", help="Run even if invoices already exist (never on real data).")

    def handle(self, *args, **options):
        if not options["confirm"]:
            raise CommandError("Refusing to run without --confirm. This writes fictional demo data.")
        if Invoice.objects.exists() and not options["force"]:
            raise CommandError(
                f"{Invoice.objects.count()} invoice(s) already exist. This looks like a real database; "
                "aborting. Use --force only on a throwaway database."
            )

        rng = random.Random(2627)
        today = timezone.localdate()
        start_day = today - timedelta(days=DAYS_BACK)

        with transaction.atomic():
            user = self._demo_user()
            self._business_profile()
            taxes = self._tax_rates()
            warehouse = get_default_warehouse()
            products = self._products(taxes)
            self._opening_stock(products, warehouse, user, start_day - timedelta(days=1))
            customers = self._customers()
            invoices = self._invoices(rng, customers, products, user, start_day, today)

        self._summary(invoices)

    def _demo_user(self):
        User = get_user_model()
        user, created = User.objects.get_or_create(
            username=DEMO_USERNAME,
            # Admin so testers see the dashboard and every report. The password is
            # public, so the demo DB is disposable: reseed it if it is vandalised.
            defaults={"first_name": "Demo", "last_name": "User", "role": User.ROLE_ADMIN},
        )
        if created:
            user.set_password(DEMO_PASSWORD)
            user.save()
        return user

    def _business_profile(self):
        profile = BusinessProfile.objects.first()
        if profile is not None:
            self.stdout.write(f"Business profile kept: {profile.business_name}")
            return profile
        return BusinessProfile.objects.create(
            business_name="Demo Distributors",
            trade_name="Demo Distributors",
            gstin=SELLER_GSTIN,
            registered_address="Unit 12, Sample Industrial Estate, Demo Road, Pune, Maharashtra 411001",
            state=SELLER_STATE,
            state_code=SELLER_STATE_CODE,
            phone="+91 90000 00000",
            email="hello@demo-distributors.example",
            terms_and_conditions="1. Goods once sold will not be taken back.\n2. Demo data only - not a real business.",
        )

    def _tax_rates(self):
        taxes = {}
        for rate in (0, 5, 12, 18):
            tax, _ = TaxRate.objects.get_or_create(name=f"GST {rate}%", defaults={"rate": Decimal(rate)})
            taxes[rate] = tax
        return taxes

    def _products(self, taxes):
        products = []
        for index, (name, hsn, gst, mrp, cost, price, qty, threshold) in enumerate(PRODUCTS, start=1):
            product, _ = Product.objects.get_or_create(
                sku=f"DEMO-{index:03d}",
                defaults={
                    "name": name,
                    "hsn_sac": hsn,
                    "tax": taxes[gst],
                    "mrp": Decimal(mrp),
                    "cost_price": Decimal(cost),
                    "default_price": Decimal(price),
                    "low_stock_threshold": Decimal(threshold),
                    "category": "Grocery" if gst != 18 else "FMCG",
                },
            )
            products.append((product, qty))
        return products

    def _opening_stock(self, products, warehouse, user, effective_date):
        with _pinned_clock(effective_date):
            for product, qty in products:
                if OpeningStock.objects.filter(product=product, warehouse=warehouse).exists():
                    continue
                create_opening_stock(
                    product=product,
                    warehouse=warehouse,
                    quantity=Decimal(qty),
                    unit=OpeningStock.UNIT_PIECE,
                    cost_per_piece=product.cost_price,
                    reason=OpeningStock.REASON_INVENTORY_INITIALIZATION,
                    effective_date=effective_date,
                    note="Demo data",
                    created_by=user,
                )

    def _customers(self):
        customers = []
        for name, ctype, gstin_body, state, code, (city, pincode), opening in CUSTOMERS:
            registered = gstin_body is not None
            address = f"Shop {len(name) % 20 + 1}, Market Road, {city}, {state} {pincode}"
            customer, _ = Customer.objects.get_or_create(
                name=name,
                defaults={
                    "customer_type": Customer.CUSTOMER_TYPE_B2B if ctype == "B2B" else Customer.CUSTOMER_TYPE_B2C,
                    "gst_registration_type": (
                        Customer.GST_REGISTRATION_REGISTERED if registered else Customer.GST_REGISTRATION_UNREGISTERED
                    ),
                    "gstin": gstin_with_checksum(gstin_body) if registered else None,
                    "state": state,
                    "state_code": code,
                    "pincode": pincode,
                    "billing_address": address,
                    "shipping_address": address,
                    "contact_info": "+91 90000 0" + f"{len(customers):04d}",
                    "opening_balance": Decimal(opening),
                    "credit_days": 30 if ctype == "B2B" else 0,
                    "is_regular": ctype == "B2B",
                },
            )
            customers.append(customer)
        return customers

    def _invoices(self, rng, customers, products, user, start_day, today):
        stock = {product.pk: Decimal(qty) for product, qty in products}
        low_stock_ids = {product.pk for product, qty in products if qty < 20}
        span = (today - start_day).days
        days = sorted(start_day + timedelta(days=rng.randint(0, span)) for _ in range(INVOICE_COUNT))
        days[-1] = today  # so the dashboard's "today" tiles are not empty
        # 60% cash, 40% credit, shuffled deterministically.
        payment_types = ["cash"] * round(INVOICE_COUNT * 0.6) + ["credit"] * (INVOICE_COUNT - round(INVOICE_COUNT * 0.6))
        rng.shuffle(payment_types)
        # Every customer gets at least one invoice; the rest are random.
        buyers = customers + [rng.choice(customers) for _ in range(INVOICE_COUNT - len(customers))]
        rng.shuffle(buyers)

        invoices = []
        for index, (day, payment_type, customer) in enumerate(zip(days, payment_types, buyers)):
            candidates = [p for p, _ in products if p.pk not in low_stock_ids]
            line_items = []
            for product in rng.sample(candidates, k=min(len(candidates), rng.randint(2, 5))):
                big_buyer = customer.customer_type == Customer.CUSTOMER_TYPE_B2B
                wanted = Decimal(rng.randint(6, 24) if big_buyer else rng.randint(1, 8))
                # Keep regular items above their low-stock threshold.
                quantity = min(wanted, stock[product.pk] - product.low_stock_threshold - 1)
                if quantity <= 0:
                    continue
                stock[product.pk] -= quantity
                line_items.append({
                    "product": product,
                    "quantity": quantity,
                    "rate_charged": product.default_price,
                    "tax_rate": product.tax.rate,
                })
            if not line_items:
                continue
            with _pinned_clock(day, minute_offset=index):
                invoice = create_invoice(
                    customer=customer,
                    created_by=user,
                    payment_type=payment_type,
                    line_items=line_items,
                    place_of_supply=customer.state_code,
                    notes="Demo invoice",
                )
            invoices.append(invoice)
        return invoices

    def _summary(self, invoices):
        customers = Customer.objects.all()
        b2b = customers.filter(customer_type=Customer.CUSTOMER_TYPE_B2B).count()
        posted = Invoice.objects.filter(state=Invoice.STATE_POSTED)
        intra = posted.filter(place_of_supply=SELLER_STATE_CODE).count()
        dues = sum((c.outstanding_balance for c in customers), Decimal("0.00"))
        numbers = list(posted.order_by("invoice_number").values_list("invoice_number", flat=True))
        self.stdout.write(self.style.SUCCESS("Demo data seeded."))
        self.stdout.write(f"  Customers: {customers.count()} (B2B {b2b}, B2C {customers.count() - b2b})")
        self.stdout.write(f"  Products: {Product.objects.count()} (low stock: "
                          f"{sum(1 for p in Product.objects.all() if p.current_stock <= p.low_stock_threshold)})")
        self.stdout.write(f"  Invoices created this run: {len(invoices)}; posted total: {posted.count()} "
                          f"(cash {posted.filter(payment_type='cash').count()}, credit {posted.filter(payment_type='credit').count()})")
        self.stdout.write(f"  Intra-state (CGST+SGST): {intra}; inter-state (IGST): {posted.count() - intra}")
        if numbers:
            self.stdout.write(f"  Numbers: {numbers[0]} .. {numbers[-1]}")
        self.stdout.write(f"  Total outstanding dues: {dues}")
        self.stdout.write(f"  Demo login: {DEMO_USERNAME} / {DEMO_PASSWORD}")
