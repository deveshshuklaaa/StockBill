"""Drop the per-product columns from the transfer header.

They now live on inventory_warehousetransferlineitem (filled by 0023).
The header keeps transfer_value as the sum of its line values, which for
every pre-existing single-product transfer equals the one line's value.

DDL only (DROP INDEX / ALTER COLUMN / DROP COLUMN): no row is updated or
deleted, so no row-level BEFORE UPDATE OR DELETE trigger can fire. When
this migration runs no trigger exists on inventory_warehousetransfer anyway;
0025 installs the append-only trigger afterwards.

Reversible: the columns are first relaxed to NULL so a rollback can re-add
them empty, copy each transfer's single line back, then restore NOT NULL.
A rollback refuses to run once any transfer has more than one line, since
that transfer cannot be expressed in the old one-product shape.
"""

import django.core.validators
import django.db.models.deletion
from decimal import Decimal

from django.db import migrations, models


def forwards_noop(apps, schema_editor):
    pass


def copy_single_line_back_to_header(apps, schema_editor):
    WarehouseTransfer = apps.get_model("inventory", "WarehouseTransfer")
    WarehouseTransferLineItem = apps.get_model("inventory", "WarehouseTransferLineItem")

    multi = (
        WarehouseTransferLineItem.objects.values("transfer_id")
        .annotate(n=models.Count("id"))
        .filter(n__gt=1)
        .values_list("transfer_id", flat=True)
    )
    if multi.exists():
        raise RuntimeError(
            "Cannot roll back: some warehouse transfers have more than one product line "
            "and cannot be stored in the old single-product header."
        )
    for line in WarehouseTransferLineItem.objects.order_by("transfer_id").iterator():
        # Historical models carry no save() override; .update() writes the row directly.
        WarehouseTransfer.objects.filter(pk=line.transfer_id).update(
            product_id=line.product_id,
            quantity=line.quantity,
            unit=line.unit,
            conversion_factor=line.conversion_factor,
            base_quantity=line.base_quantity,
            unit_cost_snapshot=line.unit_cost_snapshot,
        )


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0023_backfill_warehouse_transfer_lines'),
    ]

    operations = [
        migrations.RemoveIndex(
            model_name='warehousetransfer',
            name='inventory_w_product_d036c2_idx',
        ),
        migrations.RemoveIndex(
            model_name='warehousetransfer',
            name='inventory_w_product_3eb71d_idx',
        ),
        # Intermediate nullable state; only matters for a rollback.
        migrations.AlterField(
            model_name='warehousetransfer',
            name='product',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='transfers', to='inventory.product'),
        ),
        migrations.AlterField(
            model_name='warehousetransfer',
            name='quantity',
            field=models.DecimalField(decimal_places=3, max_digits=12, null=True, validators=[django.core.validators.MinValueValidator(Decimal('0.001'))]),
        ),
        migrations.AlterField(
            model_name='warehousetransfer',
            name='unit',
            field=models.CharField(choices=[('piece', 'Piece'), ('master box', 'Master Box')], default='piece', max_length=50, null=True),
        ),
        migrations.AlterField(
            model_name='warehousetransfer',
            name='conversion_factor',
            field=models.DecimalField(decimal_places=3, default=1, max_digits=12, null=True, validators=[django.core.validators.MinValueValidator(Decimal('0.001'))]),
        ),
        migrations.AlterField(
            model_name='warehousetransfer',
            name='base_quantity',
            field=models.DecimalField(decimal_places=3, max_digits=12, null=True, validators=[django.core.validators.MinValueValidator(Decimal('0.001'))]),
        ),
        migrations.AlterField(
            model_name='warehousetransfer',
            name='unit_cost_snapshot',
            field=models.DecimalField(decimal_places=2, max_digits=12, null=True, validators=[django.core.validators.MinValueValidator(Decimal('0.00'))]),
        ),
        migrations.RunPython(forwards_noop, copy_single_line_back_to_header),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='base_quantity',
        ),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='conversion_factor',
        ),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='product',
        ),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='quantity',
        ),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='unit',
        ),
        migrations.RemoveField(
            model_name='warehousetransfer',
            name='unit_cost_snapshot',
        ),
    ]
