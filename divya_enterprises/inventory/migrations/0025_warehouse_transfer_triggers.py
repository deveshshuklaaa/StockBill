"""Database-level append-only guard for warehouse transfers and their lines.

Before this migration inventory_warehousetransfer had only its model
save()/delete() guards and no trigger. This installs the same
reject-every-UPDATE-and-DELETE protection the other append-only tables get
(billing_payment, inventory_stockledger, supplier returns/payments) on both
the header and the new line table, via a dedicated function so it never has
to restate stockbill_protect_history()'s body.

Installed after 0023/0024: the backfill only inserts and the column drop is
DDL, so neither would have tripped it, but ordering it last keeps the
rollback path (0024's copy-back UPDATE, 0023's line delete) unblocked once
this migration is reversed.
"""

from django.db import migrations

TABLES = [
    "inventory_warehousetransfer",
    "inventory_warehousetransferlineitem",
]

TRIGGER_FUNCTION = r'''
CREATE OR REPLACE FUNCTION stockbill_protect_warehouse_transfer() RETURNS trigger AS $$
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        RAISE EXCEPTION '%% rows are append-only', TG_TABLE_NAME;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
'''


def install(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    schema_editor.execute(TRIGGER_FUNCTION)
    for table in TABLES:
        schema_editor.execute(
            f"CREATE TRIGGER stockbill_protect_{table} "
            f"BEFORE UPDATE OR DELETE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION stockbill_protect_warehouse_transfer();"
        )


def uninstall(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    for table in TABLES:
        schema_editor.execute(f"DROP TRIGGER IF EXISTS stockbill_protect_{table} ON {table};")
    schema_editor.execute("DROP FUNCTION IF EXISTS stockbill_protect_warehouse_transfer();")


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0024_remove_transfer_header_product_fields"),
    ]

    operations = [migrations.RunPython(install, uninstall)]
