"""One-time correction: fill blank HSN/SAC snapshots on posted invoice lines.

An invoice line freezes ``product.hsn_sac`` into ``hsn_sac_snapshot`` when it is
created. Products whose HSN was entered in the product master after their
invoices were posted kept a blank snapshot, so the Sales GST / GSTR-1 reports
show no HSN for those lines. Posted lines are immutable (model guard and the
``stockbill_protect_billing_invoicelineitem`` trigger), so they cannot be
fixed through the app.

Dry run (default, changes nothing):

    python manage.py backfill_hsn_snapshots

Apply:

    python manage.py backfill_hsn_snapshots --apply --audit-dir C:\\StockBill\\backups

Scope: lines of non-draft invoices dated inside --from..--to (default FY
2026-27) whose snapshot is blank. Bucket A (product now has an HSN) is filled;
Bucket B (product still blank) is listed and left alone. Non-blank snapshots
are never changed, even when they differ from the product master.

--apply runs in one transaction: disable the line trigger, UPDATE only the
``hsn_sac_snapshot`` column of Bucket A lines, write one AuditLog row per line
and a CSV + JSON export, re-enable the trigger (always, in ``finally``), commit,
then prove the trigger fires again. Re-running finds nothing left to fill.
"""

import csv
import datetime
import json
from collections import defaultdict
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, connection, transaction
from django.utils import timezone

from billing.models import AuditLog, Invoice, InvoiceLineItem

TABLE = "billing_invoicelineitem"
TRIGGER = "stockbill_protect_billing_invoicelineitem"
IMMUTABLE_MESSAGE = "Posted and cancelled invoice lines are immutable"
AUDIT_ACTION = "invoice_line_hsn_snapshot_backfill"
FY_START = datetime.date(2026, 4, 1)
FY_END = datetime.date(2027, 3, 31)


class _GuardRollback(Exception):
    """Raised to roll back the post-commit trigger probe if it ever succeeds."""


def _blank(value):
    return not (value or "").strip()


def classify(from_date, to_date, *, lock=False):
    """Return (bucket_a, bucket_b, mismatches, examined) for posted lines in the period.

    Each entry is a dict; nothing here writes. ``lock`` takes row locks on the
    candidate lines (used inside the --apply transaction).
    """
    lines = (
        InvoiceLineItem.objects.filter(
            invoice__invoice_date__gte=from_date,
            invoice__invoice_date__lte=to_date,
        )
        .exclude(invoice__state=Invoice.STATE_DRAFT)
        .select_related("invoice", "product")
        .order_by("invoice__invoice_date", "invoice__invoice_number", "invoice_id", "id")
    )
    if lock:
        lines = lines.select_for_update(of=("self",))

    bucket_a, bucket_b, mismatches = [], [], []
    examined = 0
    for line in lines:
        examined += 1
        invoice = line.invoice
        product = line.product if line.product_id else None
        product_hsn = (product.hsn_sac or "").strip() if product else ""
        entry = {
            "line_id": line.pk,
            "invoice_id": invoice.pk,
            "invoice_number": invoice.invoice_number or f"(no number, id {invoice.pk})",
            "invoice_date": invoice.invoice_date.isoformat(),
            "invoice_state": invoice.state,
            "product_id": line.product_id,
            "product_name": product.name if product else (line.product_name_snapshot or "(no product)"),
            "old_hsn": line.hsn_sac_snapshot,
            "product_hsn": product_hsn,
        }
        if _blank(line.hsn_sac_snapshot):
            if product is None:
                entry["reason"] = "line has no product"
                bucket_b.append(entry)
            elif product_hsn:
                entry["new_hsn"] = product_hsn
                bucket_a.append(entry)
            else:
                entry["reason"] = "product HSN still blank"
                bucket_b.append(entry)
        elif line.hsn_sac_snapshot.strip() != product_hsn:
            mismatches.append(entry)
    return bucket_a, bucket_b, mismatches, examined


def trigger_state():
    """pg_trigger.tgenabled for the line trigger: 'O' enabled, 'D' disabled, None missing."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid "
            "WHERE c.relname = %s AND t.tgname = %s AND NOT t.tgisinternal",
            [TABLE, TRIGGER],
        )
        row = cursor.fetchone()
    if row is None:
        return None
    value = row[0]
    return value.decode() if isinstance(value, bytes) else value


def apply_backfill(bucket_a):
    """Write Bucket A snapshots. Caller holds the transaction and the trigger is disabled."""
    by_hsn = defaultdict(list)
    for entry in bucket_a:
        by_hsn[entry["new_hsn"]].append(entry["line_id"])
    updated = 0
    for hsn, line_ids in by_hsn.items():
        # Queryset UPDATE of one column; the blank filter keeps it idempotent
        # and can never overwrite a snapshot that is already set.
        updated += (
            InvoiceLineItem.objects.filter(pk__in=line_ids, hsn_sac_snapshot__regex=r"^\s*$")
            .update(hsn_sac_snapshot=hsn)
        )
    if updated != len(bucket_a):
        raise CommandError(f"Expected to update {len(bucket_a)} lines, updated {updated}. Rolled back.")
    return updated


def write_audit(bucket_a, applied_at):
    records = []
    for entry in bucket_a:
        record = {
            "line_id": entry["line_id"],
            "invoice_number": entry["invoice_number"],
            "invoice_date": entry["invoice_date"],
            "product_id": entry["product_id"],
            "product_name": entry["product_name"],
            "old_hsn": entry["old_hsn"],
            "new_hsn": entry["new_hsn"],
            "timestamp": applied_at.isoformat(),
        }
        records.append(record)
    AuditLog.objects.bulk_create(
        AuditLog(user=None, action=AUDIT_ACTION, entity_type="InvoiceLineItem", entity_id=r["line_id"], metadata=r)
        for r in records
    )
    return records


def export_audit(records, audit_dir, applied_at):
    audit_dir = Path(audit_dir).resolve()
    audit_dir.mkdir(parents=True, exist_ok=True)
    stem = f"hsn-backfill-{timezone.localtime(applied_at):%Y%m%d-%H%M%S}"
    csv_path = audit_dir / f"{stem}.csv"
    json_path = audit_dir / f"{stem}.json"
    fields = ["line_id", "invoice_number", "invoice_date", "product_id", "product_name", "old_hsn", "new_hsn", "timestamp"]
    with csv_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(records)
    json_path.write_text(json.dumps(records, indent=2), encoding="utf-8")
    return csv_path, json_path


def probe_trigger():
    """Return True if a no-op UPDATE on a posted line is rejected by the trigger.

    The UPDATE runs in a savepoint that is always rolled back, so it can never
    change data even if the trigger were missing. Returns None when there is no
    posted line to probe.
    """
    line_id = (
        InvoiceLineItem.objects.exclude(invoice__state=Invoice.STATE_DRAFT)
        .order_by("id")
        .values_list("id", flat=True)
        .first()
    )
    if line_id is None:
        return None
    try:
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute(
                    f"UPDATE {TABLE} SET hsn_sac_snapshot = hsn_sac_snapshot WHERE id = %s", [line_id]
                )
            raise _GuardRollback
    except _GuardRollback:
        return False
    except DatabaseError as exc:
        if IMMUTABLE_MESSAGE in str(exc):
            return True
        raise


class Command(BaseCommand):
    help = "Backfill blank hsn_sac_snapshot on posted invoice lines from the product master (dry run unless --apply)."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Write the Bucket A changes (default: dry run)")
        parser.add_argument("--from", dest="from_date", type=datetime.date.fromisoformat, default=FY_START)
        parser.add_argument("--to", dest="to_date", type=datetime.date.fromisoformat, default=FY_END)
        parser.add_argument("--audit-dir", default=".", help="Folder for the CSV/JSON audit export (default: current folder)")

    def handle(self, *args, apply, from_date, to_date, audit_dir, **options):
        if connection.vendor != "postgresql":
            raise CommandError("This command needs PostgreSQL (it manages a Postgres trigger).")
        if from_date > to_date:
            raise CommandError("--from is after --to.")
        state = trigger_state()
        if state is None:
            raise CommandError(f"Trigger {TRIGGER} not found on {TABLE}; is the database migrated?")
        if state != "O":
            raise CommandError(f"Trigger {TRIGGER} is not enabled (tgenabled={state!r}). Investigate before running.")

        bucket_a, bucket_b, mismatches, examined = classify(from_date, to_date)
        self._report(from_date, to_date, bucket_a, bucket_b, mismatches, examined, apply)

        if not apply:
            self.stdout.write("\nDry run: nothing was changed. Re-run with --apply to fill Bucket A.")
            return
        if not bucket_a:
            self.stdout.write(self.style.SUCCESS("\nNothing to backfill: Bucket A is empty. No changes made."))
            return

        applied_at = timezone.now()
        written_files = []
        try:
            with transaction.atomic():
                # Deferred FK checks queued on the table would make ALTER TABLE
                # fail ("pending trigger events"); check them as they happen.
                with connection.cursor() as cursor:
                    cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")
                # Re-read under row locks inside the transaction.
                bucket_a, _, _, _ = classify(from_date, to_date, lock=True)
                with connection.cursor() as cursor:
                    cursor.execute(f"ALTER TABLE {TABLE} DISABLE TRIGGER {TRIGGER}")
                try:
                    # Savepoint: a DB error here rolls back to it, so the
                    # ENABLE below still runs on a healthy transaction.
                    with transaction.atomic():
                        updated = apply_backfill(bucket_a)
                        records = write_audit(bucket_a, applied_at)
                        written_files = list(export_audit(records, audit_dir, applied_at))
                finally:
                    with connection.cursor() as cursor:
                        cursor.execute(f"ALTER TABLE {TABLE} ENABLE TRIGGER {TRIGGER}")
                if trigger_state() != "O":
                    raise CommandError("Trigger did not re-enable; rolling back.")
        except BaseException:
            for path in written_files:
                Path(path).unlink(missing_ok=True)
            raise

        self.stdout.write(self.style.SUCCESS(f"\nCommitted: hsn_sac_snapshot filled on {updated} lines."))
        for path in written_files:
            self.stdout.write(f"Audit export: {path}")
        self.stdout.write(f"AuditLog rows written: {len(records)} (action={AUDIT_ACTION})")

        final_state = trigger_state()
        probe = probe_trigger()
        self.stdout.write(f"Trigger {TRIGGER}: tgenabled={final_state!r}")
        if probe is True:
            self.stdout.write(self.style.SUCCESS(f"Immutability check: no-op UPDATE on a posted line raised '{IMMUTABLE_MESSAGE}'."))
        elif probe is None:
            self.stdout.write(self.style.WARNING("Immutability check skipped: no posted line to probe."))
        else:
            raise CommandError("TRIGGER NOT ACTIVE: a no-op UPDATE on a posted line was accepted (rolled back). Investigate now.")

    def _report(self, from_date, to_date, bucket_a, bucket_b, mismatches, examined, apply):
        out = self.stdout.write
        out(f"HSN snapshot backfill ({'APPLY' if apply else 'DRY RUN'}): non-draft invoices dated {from_date} .. {to_date}")
        out(f"Posted/cancelled lines examined: {examined}")
        out(f"Lines in scope (blank hsn_sac_snapshot): {len(bucket_a) + len(bucket_b)}")
        out(f"  Bucket A (will backfill):     {len(bucket_a)}")
        out(f"  Bucket B (cannot backfill):   {len(bucket_b)}")
        out(f"Mismatches (informational, never changed): {len(mismatches)}")

        def by_invoice(entries):
            grouped = defaultdict(list)
            for entry in entries:
                grouped[(entry["invoice_date"], entry["invoice_number"])].append(entry)
            return sorted(grouped.items())

        if bucket_a:
            out("\nBucket A - will backfill from the product master:")
            for (date, number), entries in by_invoice(bucket_a):
                out(f"  {number}  {date}")
                for e in entries:
                    out(f"    line {e['line_id']}: product {e['product_id']} {e['product_name']!r} -> HSN {e['new_hsn']}")
        if bucket_b:
            out("\nBucket B - cannot backfill; fix these products' HSN in the product master first:")
            for (date, number), entries in by_invoice(bucket_b):
                out(f"  {number}  {date}")
                for e in entries:
                    out(f"    line {e['line_id']}: product {e['product_id']} {e['product_name']!r} ({e['reason']})")
            products = sorted({(e["product_id"], e["product_name"]) for e in bucket_b}, key=lambda p: (p[0] is None, p[0] or 0))
            out(f"  Products to fix ({len(products)}):")
            for product_id, name in products:
                out(f"    product {product_id}: {name}")
        if mismatches:
            out("\nMismatches - snapshot differs from the product's current HSN (left as billed):")
            for (date, number), entries in by_invoice(mismatches):
                out(f"  {number}  {date}")
                for e in entries:
                    out(
                        f"    line {e['line_id']}: product {e['product_id']} {e['product_name']!r} "
                        f"snapshot {e['old_hsn']!r} vs product {e['product_hsn']!r}"
                    )
