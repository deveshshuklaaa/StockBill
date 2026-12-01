"""Give every existing (single-product) warehouse transfer exactly one line.

Insert-only: rows are added to the new inventory_warehousetransferlineitem
table and the header table is only read, so the header's append-only
protection is not touched. Values are copied column for column, so each old
transfer reads back as header + one line with identical product, quantity,
unit, conversion, base quantity, cost snapshot and value.
"""

from django.db import migrations

BATCH_SIZE = 500


def copy_header_to_lines(apps, schema_editor):
    WarehouseTransfer = apps.get_model("inventory", "WarehouseTransfer")
    WarehouseTransferLineItem = apps.get_model("inventory", "WarehouseTransferLineItem")

    already_lined = WarehouseTransferLineItem.objects.values("transfer_id")
    pending = (
        WarehouseTransfer.objects.exclude(pk__in=already_lined)
        .order_by("pk")
        .values(
            "pk",
            "product_id",
            "quantity",
            "unit",
            "conversion_factor",
            "base_quantity",
            "unit_cost_snapshot",
            "transfer_value",
        )
    )
    batch = []
    for row in pending.iterator(chunk_size=BATCH_SIZE):
        batch.append(
            WarehouseTransferLineItem(
                transfer_id=row["pk"],
                product_id=row["product_id"],
                quantity=row["quantity"],
                unit=row["unit"],
                conversion_factor=row["conversion_factor"],
                base_quantity=row["base_quantity"],
                unit_cost_snapshot=row["unit_cost_snapshot"],
                transfer_value=row["transfer_value"],
            )
        )
        if len(batch) >= BATCH_SIZE:
            WarehouseTransferLineItem.objects.bulk_create(batch)
            batch = []
    if batch:
        WarehouseTransferLineItem.objects.bulk_create(batch)

    header_count = WarehouseTransfer.objects.count()
    line_count = WarehouseTransferLineItem.objects.count()
    if header_count != line_count:
        raise RuntimeError(
            f"Transfer line backfill mismatch: {header_count} transfers but {line_count} lines."
        )


def remove_backfilled_lines(apps, schema_editor):
    # Reverse of a pure insert. Runs only after 0025's trigger has been
    # dropped and 0024's copy-back has restored the header columns.
    WarehouseTransferLineItem = apps.get_model("inventory", "WarehouseTransferLineItem")
    WarehouseTransferLineItem.objects.all()._raw_delete(schema_editor.connection.alias)


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0022_warehouse_transfer_line_items"),
    ]

    operations = [migrations.RunPython(copy_header_to_lines, remove_backfilled_lines)]
