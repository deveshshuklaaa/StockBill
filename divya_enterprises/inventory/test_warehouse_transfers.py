"""Test suite for Warehouse Transfers (header + product lines).

Cases 1-27 are the original single-product suite, now posted as a transfer
with one line (``line_items: [...]``) and reading per-product values from
``line_items[0]``. Behaviour checked is unchanged except where noted:
- 12: the short-stock message is now the plain "Not enough stock for <product>".
- 26: audit metadata keeps per-product facts under ``lines``.

Cases 28+ cover multi-product transfers, all-or-nothing rollback, line
validation, list filters, line/header immutability at model and DB level,
and the 0022-0025 migrations that turn old transfers into header + one line.

1. Piece transfer
2. Master Box transfer
3. Conversion 192
4. Conversion 120
5. Conversion 252
6. Source stock decreases correctly
7. Destination stock increases correctly
8. Source WAC unchanged
9. Destination WAC when zero stock
10. Destination WAC when existing stock
11. Transfer value
12. Cannot transfer more than source stock
13. Cannot transfer zero/negative quantity
14. Source != destination
15. Inactive source rejected
16. Inactive destination rejected
17. Future date rejected
18. reason required
19. Other requires note
20. permissions
21. immutability
22. atomic rollback
23. idempotency
24. two ledger entries
25. correct movement types
26. audit log
27. total inventory valuation consistency
"""

import datetime
from decimal import Decimal
from django.contrib.auth import get_user_model
from django.db import DatabaseError, connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from billing.models import AuditLog
from inventory.models import (
    AttributeDefinition,
    Category,
    CategoryAttribute,
    InventoryBalance,
    Product,
    ProductAttributeValue,
    StockLedger,
    Warehouse,
    WarehouseTransfer,
    WarehouseTransferLineItem,
    WarehouseTransferNumberCounter,
)
from inventory.services import ensure_inventory_balance
from inventory.transfer_services import post_warehouse_transfer

User = get_user_model()

URL = "/api/inventory/transfers/"


def line(product, quantity, unit="piece", conversion_factor=None):
    item = {"product": product.id, "quantity": quantity, "unit": unit}
    if conversion_factor is not None:
        item["conversion_factor"] = conversion_factor
    return item


class WarehouseTransferTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.admin = User.objects.create_user(
            username="trf_admin", password="password", role=User.ROLE_ADMIN
        )
        self.staff = User.objects.create_user(
            username="trf_staff", password="password", role=User.ROLE_STAFF
        )

        self.wh_source = Warehouse.objects.create(
            name="Main Hub", code="HUB-MAIN", is_active=True
        )
        self.wh_dest = Warehouse.objects.create(
            name="Branch Store", code="STORE-BR", is_active=True
        )
        self.wh_inactive = Warehouse.objects.create(
            name="Closed Depot", code="DEPOT-CL", is_active=False
        )

        # Attribute system for units_per_master_box
        self.category = Category.objects.create(code="SNK_TRF", name="Snacks Transfer Test")
        self.mb_attr, _ = AttributeDefinition.objects.get_or_create(
            code="units_per_master_box",
            defaults={"name": "Units per Master Box", "data_type": AttributeDefinition.TYPE_INTEGER},
        )
        CategoryAttribute.objects.get_or_create(
            category=self.category, attribute_definition=self.mb_attr
        )

        # Products with pack sizes: 192, 120, 252, and standalone piece
        self.prod_192 = Product.objects.create(
            name="Chheda Mix 192", brand="Chheda", sku="TRF-192", catalogue_category=self.category, mrp=Decimal("10.00")
        )
        ProductAttributeValue.objects.create(
            product=self.prod_192, attribute_definition=self.mb_attr, value_integer=192
        )

        self.prod_120 = Product.objects.create(
            name="Chheda Poha 120", brand="Chheda", sku="TRF-120", catalogue_category=self.category, mrp=Decimal("10.00")
        )
        ProductAttributeValue.objects.create(
            product=self.prod_120, attribute_definition=self.mb_attr, value_integer=120
        )

        self.prod_252 = Product.objects.create(
            name="Chheda Wafers 252", brand="Chheda", sku="TRF-252", catalogue_category=self.category, mrp=Decimal("5.00")
        )
        ProductAttributeValue.objects.create(
            product=self.prod_252, attribute_definition=self.mb_attr, value_integer=252
        )

        self.prod_piece = Product.objects.create(
            name="Piece Only Biscuit", brand="Parle", sku="TRF-PC", mrp=Decimal("25.00")
        )

    def _set_stock(self, product, warehouse, quantity, average_cost):
        """Helper to initialize warehouse inventory balance directly."""
        ensure_inventory_balance(product=product, warehouse=warehouse, created_by=self.admin)
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL stockbill.allow_inventory_mutation = 'on'")
        balance = InventoryBalance.objects.get(product=product, warehouse=warehouse)
        balance._allow_service_update = True
        balance.quantity_on_hand = Decimal(str(quantity))
        balance.average_cost = Decimal(str(average_cost))
        balance.save()

        # Update product cached stock
        from django.db.models import Sum
        product._allow_stock_cache_update = True
        tot = InventoryBalance.objects.filter(product=product).aggregate(t=Sum("quantity_on_hand"))["t"] or Decimal("0.000")
        product.current_stock = tot
        product.save()

    def _qty(self, product, warehouse):
        return InventoryBalance.objects.get(product=product, warehouse=warehouse).quantity_on_hand

    def payload(self, *lines, **header):
        data = {
            "source_warehouse": self.wh_source.id,
            "destination_warehouse": self.wh_dest.id,
            "line_items": list(lines),
            "reason": WarehouseTransfer.REASON_REPLENISHMENT,
            "effective_date": timezone.localdate().isoformat(),
        }
        data.update(header)
        return data

    def post(self, *lines, **header):
        return self.client.post(URL, self.payload(*lines, **header), format="json")

    def test_1_piece_transfer(self):
        """1. Piece transfer moves stock accurately."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "12.50")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "25.000"))
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        row = res.data["line_items"][0]
        self.assertEqual(Decimal(row["base_quantity"]), Decimal("25.000"))
        self.assertEqual(Decimal(row["unit_cost_snapshot"]), Decimal("12.50"))
        self.assertEqual(Decimal(row["transfer_value"]), Decimal("312.50"))
        self.assertEqual(Decimal(res.data["transfer_value"]), Decimal("312.50"))
        self.assertEqual(res.data["line_count"], 1)

    def test_2_master_box_transfer(self):
        """2. Master Box transfer converts using units_per_master_box."""
        self._set_stock(self.prod_192, self.wh_source, "500.000", "6.20")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_192, "2.000", "master box"), reason=WarehouseTransfer.REASON_INTER_BRANCH)
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        row = res.data["line_items"][0]
        # 2 boxes * 192 = 384 pcs
        self.assertEqual(Decimal(row["base_quantity"]), Decimal("384.000"))
        self.assertEqual(Decimal(row["conversion_factor"]), Decimal("192.000"))
        self.assertEqual(Decimal(row["transfer_value"]), Decimal("2380.80"))

    def test_3_conversion_192(self):
        """3. Conversion 192 behaves correctly."""
        self._set_stock(self.prod_192, self.wh_source, "1000.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_192, "1.000", "master box", "192.000"))
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Decimal(res.data["line_items"][0]["base_quantity"]), Decimal("192.000"))

    def test_4_conversion_120(self):
        """4. Conversion 120 behaves correctly."""
        self._set_stock(self.prod_120, self.wh_source, "500.000", "7.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_120, "3.000", "master box", "120.000"))
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        # 3 * 120 = 360 pcs
        self.assertEqual(Decimal(res.data["line_items"][0]["base_quantity"]), Decimal("360.000"))

    def test_5_conversion_252(self):
        """5. Conversion 252 behaves correctly."""
        self._set_stock(self.prod_252, self.wh_source, "1000.000", "3.50")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_252, "2.000", "master box", "252.000"))
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        # 2 * 252 = 504 pcs
        self.assertEqual(Decimal(res.data["line_items"][0]["base_quantity"]), Decimal("504.000"))

    def test_6_source_stock_decreases_correctly(self):
        """6. Source stock decreases by base quantity."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "10.00")
        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "30.000"), reason=WarehouseTransfer.REASON_ORDER_FULFILLMENT)
        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("70.000"))

    def test_7_destination_stock_increases_correctly(self):
        """7. Destination stock increases by base quantity."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "10.00")
        self._set_stock(self.prod_piece, self.wh_dest, "15.000", "10.00")
        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "20.000"))
        self.assertEqual(self._qty(self.prod_piece, self.wh_dest), Decimal("35.000"))

    def test_8_source_wac_unchanged(self):
        """8. Source warehouse WAC remains untouched after transfer."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "5.20")
        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "40.000"))
        src_bal = InventoryBalance.objects.get(product=self.prod_piece, warehouse=self.wh_source)
        self.assertEqual(src_bal.average_cost, Decimal("5.20"))

    def test_9_destination_wac_when_zero_stock(self):
        """9. When destination has 0 stock, destination WAC becomes transferred unit cost."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "8.40")
        # wh_dest has 0 stock
        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "30.000"))
        dst_bal = InventoryBalance.objects.get(product=self.prod_piece, warehouse=self.wh_dest)
        self.assertEqual(dst_bal.average_cost, Decimal("8.40"))

    def test_10_destination_wac_when_existing_stock(self):
        """10. When destination has stock, WAC is recalculated with weighted average formula."""
        # Destination: 20 pcs @ 10.00 = 200.00
        # Source: 100 pcs @ 16.00
        # Transfer: 10 pcs @ 16.00 = 160.00
        # Destination resulting: 30 pcs, total val = 360.00 => WAC = 360 / 30 = 12.00
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "16.00")
        self._set_stock(self.prod_piece, self.wh_dest, "20.000", "10.00")
        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "10.000"))
        dst_bal = InventoryBalance.objects.get(product=self.prod_piece, warehouse=self.wh_dest)
        self.assertEqual(dst_bal.average_cost, Decimal("12.00"))
        self.assertEqual(dst_bal.quantity_on_hand, Decimal("30.000"))

    def test_11_transfer_value(self):
        """11. Transfer value equals transferred base quantity * source unit cost snapshot."""
        self._set_stock(self.prod_piece, self.wh_source, "80.000", "14.25")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "12.000"), reason=WarehouseTransfer.REASON_REBALANCING)
        # 12 * 14.25 = 171.00
        self.assertEqual(Decimal(res.data["line_items"][0]["transfer_value"]), Decimal("171.00"))
        self.assertEqual(Decimal(res.data["transfer_value"]), Decimal("171.00"))

    def test_12_cannot_transfer_more_than_source_stock(self):
        """12. Cannot transfer more stock than available in source warehouse."""
        self._set_stock(self.prod_piece, self.wh_source, "10.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "10.001"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            res.data["line_items"],
            [
                "Not enough stock for Piece Only Biscuit in Main Hub — only 10 pieces available, "
                "10.001 pieces requested."
            ],
        )

    def test_13_cannot_transfer_zero_or_negative_quantity(self):
        """13. Zero or negative quantity is rejected with 400."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        for bad_qty in ["0", "0.000", "-5"]:
            res = self.post(line(self.prod_piece, bad_qty))
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn("Piece Only Biscuit: quantity must be greater than zero.", str(res.data))

    def test_14_source_must_not_equal_destination(self):
        """14. Source and destination warehouses must be different."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"), destination_warehouse=self.wh_source.id)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("must be different", str(res.data))

    def test_15_inactive_source_rejected(self):
        """15. Inactive source warehouse is rejected."""
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"), source_warehouse=self.wh_inactive.id)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_16_inactive_destination_rejected(self):
        """16. Inactive destination warehouse is rejected."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"), destination_warehouse=self.wh_inactive.id)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_17_future_date_rejected(self):
        """17. Future effective date is rejected."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        future_dt = (timezone.localdate() + datetime.timedelta(days=2)).isoformat()
        res = self.post(line(self.prod_piece, "5.000"), effective_date=future_dt)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("future", str(res.data).lower())

    def test_18_reason_required(self):
        """18. Reason is required."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"), reason="")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_19_other_requires_note(self):
        """19. Reason 'Other' requires a note."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"), reason=WarehouseTransfer.REASON_OTHER, note="")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("note", str(res.data).lower())

    def test_20_permissions(self):
        """20. Admin can create, Staff is read-only, Anonymous is rejected."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        payload = self.payload(line(self.prod_piece, "5.000"))

        # Anonymous
        self.client.force_authenticate(user=None)
        res_anon = self.client.post(URL, payload, format="json")
        self.assertIn(res_anon.status_code, [status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN])

        # Staff can list
        self.client.force_authenticate(user=self.staff)
        res_list = self.client.get(URL)
        self.assertEqual(res_list.status_code, status.HTTP_200_OK)

        # Staff cannot create (403 Forbidden)
        res_staff_create = self.client.post(URL, payload, format="json")
        self.assertEqual(res_staff_create.status_code, status.HTTP_403_FORBIDDEN)

        # Admin can create
        self.client.force_authenticate(user=self.admin)
        res_admin = self.client.post(URL, payload, format="json")
        self.assertEqual(res_admin.status_code, status.HTTP_201_CREATED)

    def test_21_immutability(self):
        """21. Transfer record cannot be edited or deleted."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"))
        transfer = WarehouseTransfer.objects.get(pk=res.data["id"])

        with self.assertRaises(ValueError):
            transfer.reason = "Modified Reason"
            transfer.save()

        with self.assertRaises(ValueError):
            transfer.delete()

    def test_22_atomic_rollback(self):
        """22. Failure inside transfer rolls back all inventory balance changes."""
        from unittest.mock import patch
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "10.00")
        self.client.force_authenticate(user=self.admin)

        with patch("inventory.transfer_services.AuditLog.objects.create", side_effect=RuntimeError("Simulated DB failure")):
            with self.assertRaises(RuntimeError):
                self.post(line(self.prod_piece, "5.000"))

        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("50.000"))
        self.assertEqual(WarehouseTransfer.objects.count(), 0)
        self.assertEqual(WarehouseTransferLineItem.objects.count(), 0)

    def test_23_idempotency(self):
        """23. Replaying request with same Idempotency-Key returns existing transfer."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        payload = self.payload(line(self.prod_piece, "5.000"))
        res1 = self.client.post(URL, payload, format="json", HTTP_IDEMPOTENCY_KEY="idemp-key-trf-12345")
        self.assertEqual(res1.status_code, status.HTTP_201_CREATED)
        trf_num1 = res1.data["transfer_number"]

        res2 = self.client.post(URL, payload, format="json", HTTP_IDEMPOTENCY_KEY="idemp-key-trf-12345")
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertEqual(res2.data["transfer_number"], trf_num1)
        self.assertEqual(len(res2.data["line_items"]), 1)

        # Confirm only 1 transfer created and stock deducted once (45 remaining, not 40)
        self.assertEqual(WarehouseTransfer.objects.count(), 1)
        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("45.000"))

    def test_24_two_ledger_entries(self):
        """24. A one-line transfer creates exactly TWO StockLedger entries."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "8.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "10.000"))
        entries = StockLedger.objects.filter(reference=res.data["transfer_number"])
        self.assertEqual(entries.count(), 2)

    def test_25_correct_movement_types(self):
        """25. Correct movement types: WAREHOUSE_TRANSFER_OUT and WAREHOUSE_TRANSFER_IN."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "8.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "10.000"))
        trf_num = res.data["transfer_number"]

        out_entry = StockLedger.objects.get(reference=trf_num, warehouse=self.wh_source)
        self.assertEqual(out_entry.movement_type, StockLedger.WAREHOUSE_TRANSFER_OUT)
        self.assertEqual(out_entry.quantity_change, Decimal("-10.000"))
        self.assertEqual(out_entry.unit_cost, Decimal("8.00"))

        in_entry = StockLedger.objects.get(reference=trf_num, warehouse=self.wh_dest)
        self.assertEqual(in_entry.movement_type, StockLedger.WAREHOUSE_TRANSFER_IN)
        self.assertEqual(in_entry.quantity_change, Decimal("10.000"))
        self.assertEqual(in_entry.unit_cost, Decimal("8.00"))

    def test_26_audit_log(self):
        """26. AuditLog records warehouses, total value, user, and each line's base qty and value."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "8.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "15.000"), reason=WarehouseTransfer.REASON_INTER_BRANCH)
        audit = AuditLog.objects.filter(entity_type="WarehouseTransfer", entity_id=res.data["id"]).first()
        self.assertIsNotNone(audit)
        self.assertEqual(audit.user, self.admin)
        self.assertEqual(audit.metadata["source_warehouse_id"], self.wh_source.id)
        self.assertEqual(audit.metadata["destination_warehouse_id"], self.wh_dest.id)
        self.assertEqual(audit.metadata["transfer_value"], "120.00")
        self.assertEqual(audit.metadata["line_count"], 1)
        self.assertEqual(audit.metadata["lines"][0]["product_id"], self.prod_piece.id)
        self.assertEqual(audit.metadata["lines"][0]["base_quantity"], "15.000")
        self.assertEqual(audit.metadata["lines"][0]["transfer_value"], "120.00")

    def test_27_total_inventory_valuation_consistency(self):
        """27. Total business inventory valuation remains consistent across transfers."""
        # Source: 100 pcs @ 12.00 = 1200.00
        # Destination: 50 pcs @ 8.00 = 400.00
        # Total initial valuation: 1600.00
        # Transfer 20 pcs from source to destination.
        # Source becomes 80 pcs @ 12.00 = 960.00
        # Destination becomes: 50 * 8 + 20 * 12 = 640.00 / 70 pcs = 9.14 WAC (value = 639.80 with rounding)
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "12.00")
        self._set_stock(self.prod_piece, self.wh_dest, "50.000", "8.00")

        initial_total_val = (Decimal("100.000") * Decimal("12.00")) + (Decimal("50.000") * Decimal("8.00"))
        self.assertEqual(initial_total_val, Decimal("1600.00"))

        self.client.force_authenticate(user=self.admin)
        self.post(line(self.prod_piece, "20.000"), reason=WarehouseTransfer.REASON_REBALANCING)

        src_bal = InventoryBalance.objects.get(product=self.prod_piece, warehouse=self.wh_source)
        dst_bal = InventoryBalance.objects.get(product=self.prod_piece, warehouse=self.wh_dest)

        self.assertEqual(src_bal.quantity_on_hand + dst_bal.quantity_on_hand, Decimal("150.000"))
        new_total_val = (src_bal.quantity_on_hand * src_bal.average_cost) + (dst_bal.quantity_on_hand * dst_bal.average_cost)
        self.assertAlmostEqual(float(new_total_val), float(initial_total_val), delta=0.50)

    # ---- Multi-product transfers -------------------------------------------------

    def test_28_multi_line_transfer_moves_each_product(self):
        """28. One transfer moves several products; each line has its own movement and value."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "12.50")
        self._set_stock(self.prod_192, self.wh_source, "1000.000", "6.20")
        self._set_stock(self.prod_120, self.wh_source, "400.000", "7.00")
        self._set_stock(self.prod_120, self.wh_dest, "120.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(
            line(self.prod_piece, "25"),
            line(self.prod_192, "2", "master box"),
            line(self.prod_120, "1", "master box", "120"),
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)

        # Lines come back in the order entered, with per-line values.
        rows = res.data["line_items"]
        self.assertEqual([r["product"] for r in rows], [self.prod_piece.id, self.prod_192.id, self.prod_120.id])
        self.assertEqual([Decimal(r["base_quantity"]) for r in rows], [Decimal("25.000"), Decimal("384.000"), Decimal("120.000")])
        self.assertEqual([Decimal(r["transfer_value"]) for r in rows], [Decimal("312.50"), Decimal("2380.80"), Decimal("840.00")])
        self.assertEqual(Decimal(res.data["transfer_value"]), Decimal("3533.30"))
        self.assertEqual(res.data["line_count"], 3)
        self.assertEqual(Decimal(res.data["total_base_quantity"]), Decimal("529.000"))

        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("75.000"))
        self.assertEqual(self._qty(self.prod_piece, self.wh_dest), Decimal("25.000"))
        self.assertEqual(self._qty(self.prod_192, self.wh_source), Decimal("616.000"))
        self.assertEqual(self._qty(self.prod_192, self.wh_dest), Decimal("384.000"))
        self.assertEqual(self._qty(self.prod_120, self.wh_source), Decimal("280.000"))
        self.assertEqual(self._qty(self.prod_120, self.wh_dest), Decimal("240.000"))
        # 120 @ 5.00 + 120 @ 7.00 -> 240 @ 6.00
        self.assertEqual(
            InventoryBalance.objects.get(product=self.prod_120, warehouse=self.wh_dest).average_cost, Decimal("6.00")
        )

        # Two ledger rows per line, all pointing at the one header.
        entries = StockLedger.objects.filter(reference=res.data["transfer_number"])
        self.assertEqual(entries.count(), 6)
        self.assertEqual(set(entries.values_list("reference_id", flat=True)), {res.data["id"]})
        for product, base in ((self.prod_piece, "25"), (self.prod_192, "384"), (self.prod_120, "120")):
            out_row = entries.get(product=product, movement_type=StockLedger.WAREHOUSE_TRANSFER_OUT)
            in_row = entries.get(product=product, movement_type=StockLedger.WAREHOUSE_TRANSFER_IN)
            self.assertEqual(out_row.warehouse, self.wh_source)
            self.assertEqual(out_row.quantity_change, -Decimal(base))
            self.assertEqual(in_row.warehouse, self.wh_dest)
            self.assertEqual(in_row.quantity_change, Decimal(base))

        transfer = WarehouseTransfer.objects.get(pk=res.data["id"])
        self.assertEqual(transfer.line_items.count(), 3)
        self.assertEqual(sum(l.transfer_value for l in transfer.line_items.all()), transfer.transfer_value)

    def test_29_one_short_line_rolls_back_whole_transfer(self):
        """29. If one line lacks stock, nothing moves and no number is used."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "12.50")
        self._set_stock(self.prod_192, self.wh_source, "100.000", "6.20")  # 2 boxes = 384 needed
        self.client.force_authenticate(user=self.admin)
        counter_before = list(WarehouseTransferNumberCounter.objects.values_list("fy_code", "last_serial"))
        res = self.post(
            line(self.prod_piece, "25"),
            line(self.prod_192, "2", "master box"),
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            res.data["line_items"],
            ["Not enough stock for Chheda Mix 192 in Main Hub — only 100 pieces available, 384 pieces requested."],
        )
        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("100.000"))
        self.assertEqual(self._qty(self.prod_192, self.wh_source), Decimal("100.000"))
        self.assertFalse(
            InventoryBalance.objects.filter(warehouse=self.wh_dest, quantity_on_hand__gt=0).exists()
        )
        self.assertEqual(WarehouseTransfer.objects.count(), 0)
        self.assertEqual(WarehouseTransferLineItem.objects.count(), 0)
        self.assertFalse(StockLedger.objects.filter(movement_type__startswith="WAREHOUSE_TRANSFER").exists())
        self.assertEqual(
            list(WarehouseTransferNumberCounter.objects.values_list("fy_code", "last_serial")), counter_before
        )

    def test_30_service_rollback_when_later_line_short(self):
        """30. Called directly, the service raises and leaves earlier lines unmoved."""
        from rest_framework import serializers as drf_serializers

        self._set_stock(self.prod_piece, self.wh_source, "100.000", "12.50")
        self._set_stock(self.prod_252, self.wh_source, "5.000", "3.50")
        with self.assertRaises(drf_serializers.ValidationError):
            post_warehouse_transfer(
                source_warehouse=self.wh_source,
                destination_warehouse=self.wh_dest,
                line_items=[
                    {"product": self.prod_piece, "quantity": Decimal("10"), "unit": "piece"},
                    {"product": self.prod_252, "quantity": Decimal("6"), "unit": "piece"},
                ],
                reason=WarehouseTransfer.REASON_REPLENISHMENT,
                effective_date=timezone.localdate(),
                created_by=self.admin,
            )
        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("100.000"))
        self.assertEqual(WarehouseTransfer.objects.count(), 0)

    def test_31_every_short_line_is_named(self):
        """31. All short products are reported together, by name."""
        self._set_stock(self.prod_piece, self.wh_source, "1.000", "12.50")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "2"), line(self.prod_120, "1"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            res.data["line_items"],
            [
                "Not enough stock for Piece Only Biscuit in Main Hub — only 1 piece available, 2 pieces requested.",
                "Not enough stock for Chheda Poha 120 in Main Hub — none available, 1 piece requested.",
            ],
        )

    def test_32_line_validation(self):
        """32. Empty list, duplicate products, inactive products and bad units are rejected by name."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "1.00")
        self.client.force_authenticate(user=self.admin)

        res = self.post()
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Add at least one product to transfer.", str(res.data))

        res = self.post(line(self.prod_piece, "1"), line(self.prod_piece, "2"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Piece Only Biscuit is listed more than once", str(res.data))

        res = self.post(line(self.prod_piece, "1", "master box"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Piece Only Biscuit has no master box size", str(res.data))

        res = self.post(line(self.prod_192, "1", "master box", "100"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Chheda Mix 192: a master box holds 192 pieces", str(res.data))

        Product.objects.filter(pk=self.prod_120.pk).update(is_active=False)
        res = self.post(line(self.prod_piece, "1"), line(self.prod_120, "1"))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Chheda Poha 120 is inactive and cannot be transferred.", str(res.data))

        res = self.post({"quantity": "1", "unit": "piece"})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

        self.assertEqual(WarehouseTransfer.objects.count(), 0)
        self.assertEqual(self._qty(self.prod_piece, self.wh_source), Decimal("100.000"))

    def test_33_list_filters_and_summary(self):
        """33. List rows carry their lines; product filter and search look inside lines."""
        self._set_stock(self.prod_piece, self.wh_source, "100.000", "1.00")
        self._set_stock(self.prod_252, self.wh_source, "100.000", "1.00")
        self._set_stock(self.prod_120, self.wh_source, "100.000", "1.00")
        self.client.force_authenticate(user=self.admin)
        multi = self.post(line(self.prod_piece, "1"), line(self.prod_252, "2")).data
        single = self.post(line(self.prod_120, "3")).data

        res = self.client.get(URL)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        rows = {r["id"]: r for r in res.data["results"]}
        self.assertEqual(rows[multi["id"]]["line_count"], 2)
        self.assertEqual(
            [l["product_name"] for l in rows[multi["id"]]["line_items"]], ["Piece Only Biscuit", "Chheda Wafers 252"]
        )
        self.assertEqual(rows[single["id"]]["line_count"], 1)

        res = self.client.get(URL, {"product": self.prod_252.id})
        self.assertEqual([r["id"] for r in res.data["results"]], [multi["id"]])

        res = self.client.get(URL, {"search": "wafers"})
        self.assertEqual([r["id"] for r in res.data["results"]], [multi["id"]])

        res = self.client.get(URL, {"search": "TRF-120"})
        self.assertEqual([r["id"] for r in res.data["results"]], [single["id"]])

        detail = self.client.get(f"{URL}{multi['id']}/")
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(len(detail.data["line_items"]), 2)

    def test_34_line_items_are_immutable(self):
        """34. Lines cannot be edited or deleted, through the model or straight SQL."""
        self._set_stock(self.prod_piece, self.wh_source, "50.000", "5.00")
        self.client.force_authenticate(user=self.admin)
        res = self.post(line(self.prod_piece, "5.000"))
        line_item = WarehouseTransferLineItem.objects.get(transfer_id=res.data["id"])

        with self.assertRaises(ValueError):
            line_item.quantity = Decimal("1")
            line_item.save()
        with self.assertRaises(ValueError):
            line_item.delete()

        for sql in (
            "UPDATE inventory_warehousetransferlineitem SET quantity = 1 WHERE id = %s",
            "DELETE FROM inventory_warehousetransferlineitem WHERE id = %s",
        ):
            with self.assertRaisesMessage(DatabaseError, "inventory_warehousetransferlineitem rows are append-only"):
                with transaction.atomic(), connection.cursor() as cursor:
                    cursor.execute(sql, [line_item.pk])
        for sql in (
            "UPDATE inventory_warehousetransfer SET note = 'x' WHERE id = %s",
            "DELETE FROM inventory_warehousetransfer WHERE id = %s",
        ):
            with self.assertRaisesMessage(DatabaseError, "inventory_warehousetransfer rows are append-only"):
                with transaction.atomic(), connection.cursor() as cursor:
                    cursor.execute(sql, [res.data["id"]])

        line_item.refresh_from_db()
        self.assertEqual(line_item.quantity, Decimal("5.000"))


class WarehouseTransferLineMigrationTests(TransactionTestCase):
    """35. Migrations 0022-0025: an old single-product transfer becomes header + one line."""

    before = [("inventory", "0021_supplier_payment_triggers")]
    after = [("inventory", "0025_warehouse_transfer_triggers")]

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(executor.loader.graph.leaf_nodes())
        super().tearDown()

    def test_old_transfer_reads_back_as_header_plus_one_line_and_reverses(self):
        executor = MigrationExecutor(connection)
        executor.migrate(self.before)
        old_apps = executor.loader.project_state(self.before).apps
        OldWarehouse = old_apps.get_model("inventory", "Warehouse")  # noqa: N806
        OldProduct = old_apps.get_model("inventory", "Product")  # noqa: N806
        OldTransfer = old_apps.get_model("inventory", "WarehouseTransfer")  # noqa: N806

        src = OldWarehouse.objects.create(name="Old Hub", code="OLD-HUB")
        dst = OldWarehouse.objects.create(name="Old Van", code="OLD-VAN")
        product = OldProduct.objects.create(name="Old Mix", sku="OLD-MIX", mrp=Decimal("10"))
        old = OldTransfer.objects.create(
            transfer_number="TRF/26-27/000041",
            product=product,
            source_warehouse=src,
            destination_warehouse=dst,
            quantity=Decimal("2.000"),
            unit="master box",
            conversion_factor=Decimal("192.000"),
            base_quantity=Decimal("384.000"),
            unit_cost_snapshot=Decimal("6.20"),
            transfer_value=Decimal("2380.80"),
            reason="Other",
            note="legacy",
            effective_date=datetime.date(2026, 11, 2),
        )

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(self.after)
        new_apps = executor.loader.project_state(self.after).apps
        Transfer = new_apps.get_model("inventory", "WarehouseTransfer")  # noqa: N806
        Line = new_apps.get_model("inventory", "WarehouseTransferLineItem")  # noqa: N806

        header = Transfer.objects.get(pk=old.pk)
        self.assertEqual(header.transfer_number, "TRF/26-27/000041")
        self.assertEqual(header.transfer_value, Decimal("2380.80"))
        self.assertEqual((header.reason, header.note), ("Other", "legacy"))
        self.assertEqual(header.effective_date, datetime.date(2026, 11, 2))
        lines = list(Line.objects.filter(transfer_id=old.pk))
        self.assertEqual(len(lines), 1)
        moved = lines[0]
        self.assertEqual(moved.product_id, product.pk)
        self.assertEqual(moved.quantity, Decimal("2.000"))
        self.assertEqual(moved.unit, "master box")
        self.assertEqual(moved.conversion_factor, Decimal("192.000"))
        self.assertEqual(moved.base_quantity, Decimal("384.000"))
        self.assertEqual(moved.unit_cost_snapshot, Decimal("6.20"))
        self.assertEqual(moved.transfer_value, Decimal("2380.80"))

        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT tgrelid::regclass::text FROM pg_trigger "
                "WHERE tgname LIKE 'stockbill_protect_inventory_warehousetransfer%%' ORDER BY 1"
            )
            self.assertEqual(
                [r[0] for r in cursor.fetchall()],
                ["inventory_warehousetransfer", "inventory_warehousetransferlineitem"],
            )

        # And back: the header regains its product columns with the same values.
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(self.before)
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT product_id, quantity, unit, conversion_factor, base_quantity, unit_cost_snapshot, transfer_value "
                "FROM inventory_warehousetransfer WHERE id = %s",
                [old.pk],
            )
            self.assertEqual(
                cursor.fetchone(),
                (product.pk, Decimal("2.000"), "master box", Decimal("192.000"), Decimal("384.000"),
                 Decimal("6.20"), Decimal("2380.80")),
            )
