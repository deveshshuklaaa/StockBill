"""Plain-language stock errors: no trailing-zero quantities, unit named."""

from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase
from rest_framework import serializers

from inventory.models import Product, StockLedger
from inventory.services import adjust_inventory, insufficient_stock_message, stock_quantity_text


class StockQuantityTextTests(SimpleTestCase):
    def test_trims_trailing_zeros_and_names_the_unit(self):
        self.assertEqual(stock_quantity_text(Decimal("40.000")), "40 pieces")
        self.assertEqual(stock_quantity_text(Decimal("2.500"), Product.UNIT_BOX), "2.5 boxes")
        self.assertEqual(stock_quantity_text(Decimal("100.000"), Product.UNIT_CARTON), "100 cartons")
        self.assertEqual(stock_quantity_text(Decimal("1.000")), "1 piece")
        self.assertEqual(stock_quantity_text(Decimal("0.000")), "0 pieces")

    def test_insufficient_stock_message_reads_like_a_sentence(self):
        product = Product(name="Mixture 100", base_unit=Product.UNIT_PIECE)
        self.assertEqual(
            insufficient_stock_message(product, Decimal("40.000")),
            "Not enough stock for Mixture 100 — only 40 pieces available.",
        )
        self.assertEqual(
            insufficient_stock_message(product, Decimal("0.000")),
            "Not enough stock for Mixture 100 — none available.",
        )


class AdjustInventoryMessageTests(TestCase):
    def test_overdraw_reports_plain_available_quantity(self):
        user = get_user_model().objects.create_user(username="msg-admin", password="StrongPass123!", role="admin")
        product = Product.objects.create(name="Mixture 100", default_price=Decimal("10.00"), current_stock=Decimal("0.000"))
        adjust_inventory(product=product, quantity_delta=Decimal("40.000"), movement_type=StockLedger.OPENING_STOCK, created_by=user)
        with self.assertRaises(serializers.ValidationError) as ctx:
            adjust_inventory(product=product, quantity_delta=Decimal("-41.000"), movement_type=StockLedger.SALE, created_by=user)
        detail = ctx.exception.detail["quantity"]
        message = str(detail[0] if isinstance(detail, list) else detail)
        self.assertEqual(message, "Not enough stock for Mixture 100 — only 40 pieces available.")
        self.assertNotIn("40.000", message)
