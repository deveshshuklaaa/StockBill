"""backfill_hsn_snapshots: one-time fill of blank HSN snapshots on posted invoice lines."""

import datetime
import io
import json
import shutil
import tempfile
from decimal import Decimal
from pathlib import Path
from unittest import mock

from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import DatabaseError, connection, transaction
from django.forms.models import model_to_dict
from django.test import TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext

from billing.management.commands import backfill_hsn_snapshots as cmd
from billing.models import AuditLog, Invoice, InvoiceLineItem
from inventory.models import Product, TaxRate

LINE_FIELDS = [f.name for f in InvoiceLineItem._meta.concrete_fields]


class FixtureMixin:
    """Posted/cancelled/draft lines with blank, whitespace, set and mismatched snapshots."""

    @classmethod
    def build_fixture(cls):
        tax = TaxRate.objects.create(name="GST 5% backfill", rate=Decimal("5.00"))

        def product(name, sku, hsn):
            return Product.objects.create(
                name=name, sku=sku, hsn_sac=hsn, base_unit=Product.UNIT_PIECE, unit_type=Product.UNIT_PIECE,
                unit_conversion_factor=1, default_price=Decimal("50.00"), cost_price=Decimal("35.00"), tax=tax,
            )

        cls.chips = product("Banana Chips 200g", "BF-CHIPS", "")
        cls.nuts = product("Salted Peanuts 100g", "BF-NUTS", "")
        cls.mix = product("Namkeen Mix 400g", "BF-MIX", "")
        cls.old = product("Masala Peanuts 1kg", "BF-OLD", "")

        def invoice(number, date, state):
            return Invoice.objects.create(
                invoice_number=number, invoice_date=date, state=state,
                total_amount=Decimal("105.00"), round_off=Decimal("0.00"),
            )

        def line(inv, prod, hsn):
            return InvoiceLineItem.objects.create(
                invoice=inv, product=prod, quantity=Decimal("2"), base_quantity=Decimal("2"),
                rate_charged=Decimal("50.00"), tax_rate=Decimal("5.00"), tax_amount=Decimal("5.00"),
                cgst_rate=Decimal("2.50"), cgst_amount=Decimal("2.50"), sgst_rate=Decimal("2.50"),
                sgst_amount=Decimal("2.50"), line_total=Decimal("105.00"),
                taxable_value_snapshot=Decimal("100.00"), product_name_snapshot=prod.name, hsn_sac_snapshot=hsn,
            )

        nov = datetime.date(2026, 11, 10)
        cls.posted = invoice("A000101", nov, Invoice.STATE_POSTED)
        cls.cancelled = invoice("A000102", datetime.date(2026, 11, 12), Invoice.STATE_CANCELLED)
        cls.draft = invoice(None, nov, Invoice.STATE_DRAFT)
        cls.last_fy = invoice("A000050", datetime.date(2026, 3, 31), Invoice.STATE_POSTED)

        cls.line_a1 = line(cls.posted, cls.chips, "")         # A: blank, product gets HSN
        cls.line_a2 = line(cls.cancelled, cls.nuts, "  ")     # A: whitespace counts as blank
        cls.line_b = line(cls.posted, cls.mix, "")            # B: product still blank
        cls.line_mismatch = line(cls.posted, cls.nuts, "20081990")  # set, differs: never touched
        cls.line_draft = line(cls.draft, cls.chips, "")       # out of scope: draft
        cls.line_last_fy = line(cls.last_fy, cls.old, "")     # out of scope: FY 2025-26

        # The product master is corrected after the invoices were posted.
        Product.objects.filter(pk=cls.chips.pk).update(hsn_sac="20081910")
        Product.objects.filter(pk=cls.nuts.pk).update(hsn_sac="20081100")
        Product.objects.filter(pk=cls.old.pk).update(hsn_sac="20081100")

    def make_audit_dir(self):
        self.audit_dir = Path(tempfile.mkdtemp(prefix="hsn-backfill-test-"))
        self.addCleanup(shutil.rmtree, self.audit_dir, ignore_errors=True)

    def run_cmd(self, *args):
        out = io.StringIO()
        call_command("backfill_hsn_snapshots", *args, "--audit-dir", str(self.audit_dir), stdout=out)
        return out.getvalue()

    def snapshot_all_lines(self):
        return {line.pk: model_to_dict(line, fields=LINE_FIELDS) for line in InvoiceLineItem.objects.all()}

    def assert_trigger_active(self):
        self.assertEqual(cmd.trigger_state(), "O")
        with self.assertRaisesMessage(DatabaseError, cmd.IMMUTABLE_MESSAGE):
            with transaction.atomic(), connection.cursor() as cursor:
                cursor.execute(
                    "UPDATE billing_invoicelineitem SET hsn_sac_snapshot = hsn_sac_snapshot WHERE id = %s",
                    [self.line_mismatch.pk],
                )


class BackfillHsnSnapshotsTests(FixtureMixin, TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.build_fixture()

    def setUp(self):
        self.make_audit_dir()

    def test_dry_run_reports_buckets_and_changes_nothing(self):
        before = self.snapshot_all_lines()
        output = self.run_cmd()

        self.assertEqual(self.snapshot_all_lines(), before)
        self.assertFalse(AuditLog.objects.filter(action=cmd.AUDIT_ACTION).exists())
        self.assertEqual(list(self.audit_dir.iterdir()), [])
        self.assertIn("Lines in scope (blank hsn_sac_snapshot): 3", output)
        self.assertIn("Bucket A (will backfill):     2", output)
        self.assertIn("Bucket B (cannot backfill):   1", output)
        self.assertIn("Mismatches (informational, never changed): 1", output)
        self.assertIn(f"line {self.line_a1.pk}: product {self.chips.pk} 'Banana Chips 200g' -> HSN 20081910", output)
        self.assertIn(f"product {self.mix.pk}: Namkeen Mix 400g", output)
        self.assertIn("snapshot '20081990' vs product '20081100'", output)
        self.assertIn("Dry run: nothing was changed", output)
        self.assert_trigger_active()

    def test_apply_changes_only_bucket_a_snapshot_column(self):
        before = self.snapshot_all_lines()
        output = self.run_cmd("--apply")
        after = self.snapshot_all_lines()

        expected = {self.line_a1.pk: "20081910", self.line_a2.pk: "20081100"}
        for line_id, row in before.items():
            changed = {k for k in row if row[k] != after[line_id][k]}
            if line_id in expected:
                self.assertEqual(changed, {"hsn_sac_snapshot"})
                self.assertEqual(after[line_id]["hsn_sac_snapshot"], expected[line_id])
            else:
                self.assertEqual(changed, set(), f"line {line_id} must not change")

        logs = AuditLog.objects.filter(action=cmd.AUDIT_ACTION).order_by("entity_id")
        self.assertEqual([log.entity_id for log in logs], sorted(expected))
        meta = logs.get(entity_id=self.line_a1.pk).metadata
        self.assertEqual(
            {k: meta[k] for k in ("invoice_number", "invoice_date", "product_id", "product_name", "old_hsn", "new_hsn")},
            {"invoice_number": "A000101", "invoice_date": "2026-11-10", "product_id": self.chips.pk,
             "product_name": "Banana Chips 200g", "old_hsn": "", "new_hsn": "20081910"},
        )
        files = sorted(p.suffix for p in self.audit_dir.iterdir())
        self.assertEqual(files, [".csv", ".json"])
        exported = json.loads(next(self.audit_dir.glob("*.json")).read_text(encoding="utf-8"))
        self.assertEqual(sorted(r["line_id"] for r in exported), sorted(expected))
        self.assertIn("Committed: hsn_sac_snapshot filled on 2 lines.", output)
        self.assertIn("Immutability check: no-op UPDATE on a posted line raised", output)
        self.assert_trigger_active()

    def test_apply_is_idempotent(self):
        self.run_cmd("--apply")
        once = self.snapshot_all_lines()
        audit_count = AuditLog.objects.filter(action=cmd.AUDIT_ACTION).count()

        output = self.run_cmd("--apply")
        self.assertEqual(self.snapshot_all_lines(), once)
        self.assertEqual(AuditLog.objects.filter(action=cmd.AUDIT_ACTION).count(), audit_count)
        self.assertIn("Bucket A (will backfill):     0", output)
        self.assertIn("Bucket B (cannot backfill):   1", output)
        self.assertIn("Nothing to backfill", output)
        self.assert_trigger_active()

    def _assert_finally_enabled(self, queries):
        # The ENABLE ran on the error path itself (try/finally), after the
        # DISABLE, not merely undone by the rollback.
        sql = [q["sql"] for q in queries.captured_queries]
        disable = next(i for i, q in enumerate(sql) if "DISABLE TRIGGER" in q)
        enable = next(i for i, q in enumerate(sql) if "ENABLE TRIGGER" in q and "DISABLE" not in q)
        self.assertLess(disable, enable)

    def _assert_failed_apply_left_no_trace(self, before):
        self.assertEqual(self.snapshot_all_lines(), before)
        self.assertFalse(AuditLog.objects.filter(action=cmd.AUDIT_ACTION).exists())
        self.assertEqual(list(self.audit_dir.iterdir()), [])
        self.assert_trigger_active()

    def test_trigger_re_enabled_after_python_exception(self):
        before = self.snapshot_all_lines()
        with mock.patch.object(cmd, "export_audit", side_effect=OSError("disk full")):
            with self.assertRaises(OSError), CaptureQueriesContext(connection) as queries:
                self.run_cmd("--apply")
        self._assert_finally_enabled(queries)
        self._assert_failed_apply_left_no_trace(before)

    def test_trigger_re_enabled_after_database_error(self):
        before = self.snapshot_all_lines()

        def broken_audit(bucket_a, applied_at):
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1 / 0")

        with mock.patch.object(cmd, "write_audit", side_effect=broken_audit):
            with self.assertRaises(DatabaseError), CaptureQueriesContext(connection) as queries:
                self.run_cmd("--apply")
        self._assert_finally_enabled(queries)
        self._assert_failed_apply_left_no_trace(before)

    def test_refuses_when_trigger_disabled(self):
        with connection.cursor() as cursor:
            # Flush the fixture's deferred FK checks so ALTER TABLE is allowed.
            cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")
            cursor.execute(f"ALTER TABLE {cmd.TABLE} DISABLE TRIGGER {cmd.TRIGGER}")
        try:
            with self.assertRaisesMessage(CommandError, "is not enabled"):
                self.run_cmd("--apply")
        finally:
            with connection.cursor() as cursor:
                cursor.execute(f"ALTER TABLE {cmd.TABLE} ENABLE TRIGGER {cmd.TRIGGER}")


class BackfillHsnSnapshotsCommitTests(FixtureMixin, TransactionTestCase):
    """Real COMMIT (no wrapping test transaction): trigger is live afterwards."""

    def setUp(self):
        self.build_fixture()
        self.make_audit_dir()

    def test_apply_commits_and_trigger_fires_after_commit(self):
        output = self.run_cmd("--apply")
        self.assertIn("Committed: hsn_sac_snapshot filled on 2 lines.", output)
        self.assertIn("tgenabled='O'", output)
        self.assertIn("Immutability check: no-op UPDATE on a posted line raised", output)
        self.assertTrue(connection.get_autocommit())
        self.assertEqual(
            InvoiceLineItem.objects.get(pk=self.line_a1.pk).hsn_sac_snapshot, "20081910"
        )
        self.assert_trigger_active()
        line = InvoiceLineItem.objects.get(pk=self.line_a1.pk)
        line.hsn_sac_snapshot = "99999999"
        with self.assertRaisesMessage(ValueError, cmd.IMMUTABLE_MESSAGE):
            line.save()
