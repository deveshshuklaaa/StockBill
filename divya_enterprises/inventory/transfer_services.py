"""Warehouse Transfer service: atomic multi-product stock transfer between warehouses.

A transfer is a header (number, source, destination, reason, note, date,
total value) plus one line per product moved.

Strict rules:
- Base units (pieces) are authoritative.
- Master box quantity is converted using product's units_per_master_box dynamic attribute.
- Source and destination warehouses must be different and active.
- Every product must be active and appear on at most one line.
- Source warehouse WAC remains unchanged.
- Destination warehouse WAC is recalculated using weighted-average cost formula.
- Total company inventory valuation remains unchanged.
- Two StockLedger movements per line: WAREHOUSE_TRANSFER_OUT and WAREHOUSE_TRANSFER_IN.
- One transaction: if any line fails (validation, stock), nothing moves.
- Deadlock-free row locking in one deterministic order: products by id, then
  balances by (product id, warehouse id). Products-before-balances matches
  invoice and purchase posting.
- Numbering is allocated inside the same atomic transaction.
- Immutability: transfers, lines and ledger rows are append-only.
"""

from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from django.db import connection, transaction
from rest_framework import serializers

from billing.models import AuditLog

from .models import (
    InventoryBalance,
    Product,
    StockLedger,
    WarehouseTransfer,
    WarehouseTransferIdempotencyKey,
    WarehouseTransferLineItem,
)
from .purchase_services import _master_box_size
from .services import ensure_inventory_balance, sellable_stock_total, stock_quantity_text
from .transfer_numbering import next_transfer_number


MONEY_QUANTUM = Decimal("0.01")
QUANTITY_QUANTUM = Decimal("0.001")
# Generous for a van load (~40 products) while bounding how many rows one
# request can lock.
MAX_TRANSFER_LINES = 200


def _money(value):
    return Decimal(str(value)).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)


def _quantity(value):
    return Decimal(str(value)).quantize(QUANTITY_QUANTUM)


def _to_decimal(value):
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return None


def _validate_line(row_number, item):
    """Resolve one requested line into authoritative base units.

    Returns (validated_line, error_message); exactly one of them is None.
    Messages name the product when there is one, else the row number.
    """
    item = item or {}
    product = item.get("product")
    if product is None:
        return None, f"Row {row_number}: choose a product."
    name = product.name
    if not getattr(product, "is_active", True):
        return None, f"{name} is inactive and cannot be transferred."

    unit = str(item.get("unit") or WarehouseTransfer.UNIT_PIECE).strip().lower()
    if unit not in {WarehouseTransfer.UNIT_PIECE, WarehouseTransfer.UNIT_MASTER_BOX}:
        return None, f"{name}: unknown unit '{item.get('unit')}'; use piece or master box."

    if unit == WarehouseTransfer.UNIT_MASTER_BOX:
        master_box = _master_box_size(product)
        if master_box is None or master_box <= 0:
            return None, f"{name} has no master box size; transfer it in pieces."
        factor = Decimal(master_box)
        submitted = item.get("conversion_factor")
        if submitted not in (None, ""):
            submitted_factor = _to_decimal(submitted)
            if submitted_factor is None:
                return None, f"{name}: the master box size is not a valid number."
            if submitted_factor != factor:
                return None, f"{name}: a master box holds {master_box} pieces (got {submitted})."
    else:
        factor = Decimal(1)

    quantity = _to_decimal(item.get("quantity"))
    if quantity is None:
        return None, f"{name}: enter a valid quantity."
    if quantity <= 0:
        return None, f"{name}: quantity must be greater than zero."
    base_quantity = _quantity(quantity * factor)
    if base_quantity <= 0:
        return None, f"{name}: quantity in pieces must be greater than zero."

    return {
        "product": product,
        "quantity": quantity,
        "unit": unit,
        "conversion_factor": factor,
        "base_quantity": base_quantity,
    }, None


def validate_transfer_payload(
    *,
    source_warehouse,
    destination_warehouse,
    line_items,
    reason,
    effective_date,
    note="",
):
    """Validate the header and every line before acquiring locks.

    ``line_items`` is a list of dicts: product (Product), quantity, unit,
    optional conversion_factor. All line problems are reported together.
    Stock availability is checked later, under lock.
    """
    if not source_warehouse:
        raise serializers.ValidationError({"source_warehouse": "Source warehouse is required."})
    if not destination_warehouse:
        raise serializers.ValidationError({"destination_warehouse": "Destination warehouse is required."})

    if source_warehouse.pk == destination_warehouse.pk:
        raise serializers.ValidationError(
            {"destination_warehouse": "Source and destination warehouses must be different."}
        )

    if not getattr(source_warehouse, "is_active", True):
        raise serializers.ValidationError(
            {"source_warehouse": "Source warehouse must be active for a new transfer."}
        )
    if not getattr(destination_warehouse, "is_active", True):
        raise serializers.ValidationError(
            {"destination_warehouse": "Destination warehouse must be active for a new transfer."}
        )

    # Effective Date
    if not effective_date:
        raise serializers.ValidationError({"effective_date": "Effective date is required."})
    if isinstance(effective_date, str):
        try:
            effective_date = date.fromisoformat(effective_date)
        except ValueError:
            raise serializers.ValidationError({"effective_date": "Date must use YYYY-MM-DD format."})

    if effective_date > date.today():
        raise serializers.ValidationError({"effective_date": "Effective date cannot be in the future."})

    # Reason & Note
    reason = str(reason or "").strip()
    if not reason:
        raise serializers.ValidationError({"reason": "Reason is required."})

    note = str(note or "").strip()
    if reason == WarehouseTransfer.REASON_OTHER and not note:
        raise serializers.ValidationError({"note": "A note is required when reason is 'Other'."})

    # Lines
    line_items = list(line_items or [])
    if not line_items:
        raise serializers.ValidationError({"line_items": "Add at least one product to transfer."})
    if len(line_items) > MAX_TRANSFER_LINES:
        raise serializers.ValidationError(
            {"line_items": f"A transfer can move at most {MAX_TRANSFER_LINES} products; split it into two transfers."}
        )

    validated_lines = []
    errors = []
    seen = set()
    for row_number, item in enumerate(line_items, start=1):
        line, error = _validate_line(row_number, item)
        if error:
            errors.append(error)
            continue
        product_id = line["product"].pk
        if product_id in seen:
            message = f"{line['product'].name} is listed more than once; combine it into one row."
            if message not in errors:
                errors.append(message)
            continue
        seen.add(product_id)
        validated_lines.append(line)
    if errors:
        raise serializers.ValidationError({"line_items": errors})

    return {
        "source_warehouse": source_warehouse,
        "destination_warehouse": destination_warehouse,
        "line_items": validated_lines,
        "effective_date": effective_date,
        "reason": reason,
        "note": note,
    }


def _short_stock_message(product, warehouse, available, requested):
    unit = product.base_unit
    if available <= 0:
        left = "none available"
    else:
        left = f"only {stock_quantity_text(available, unit)} available"
    return (
        f"Not enough stock for {product.name} in {warehouse.name} — {left}, "
        f"{stock_quantity_text(requested, unit)} requested."
    )


@transaction.atomic
def post_warehouse_transfer(
    *,
    source_warehouse,
    destination_warehouse,
    line_items,
    reason,
    effective_date,
    created_by,
    note="",
    idempotency_key=None,
    request_hash="",
):
    """Execute a multi-product warehouse transfer atomically with ordered locking."""
    validated = validate_transfer_payload(
        source_warehouse=source_warehouse,
        destination_warehouse=destination_warehouse,
        line_items=line_items,
        reason=reason,
        effective_date=effective_date,
        note=note,
    )

    src_wh = validated["source_warehouse"]
    dst_wh = validated["destination_warehouse"]
    eff_date = validated["effective_date"]
    transfer_reason = validated["reason"]
    transfer_note = validated["note"]
    # Lines keep the order the user entered them; locks follow product id.
    lines = validated["line_items"]
    product_ids = sorted(line["product"].pk for line in lines)
    ordered_warehouses = sorted([src_wh, dst_wh], key=lambda w: w.pk)

    # 1. Lock products in id order (evaluated as a list so the order holds).
    locked_products = {
        product.pk: product
        for product in Product.objects.select_for_update().filter(pk__in=product_ids).order_by("pk")
    }
    inactive = [locked_products[pid].name for pid in product_ids if not locked_products[pid].is_active]
    if inactive:
        raise serializers.ValidationError(
            {"line_items": [f"{name} is inactive and cannot be transferred." for name in inactive]}
        )

    # 2. Make sure every balance row exists, then lock them in (product, warehouse) order.
    for pid in product_ids:
        for wh in ordered_warehouses:
            ensure_inventory_balance(product=locked_products[pid], warehouse=wh, created_by=created_by)
    balances = {}
    for pid in product_ids:
        for wh in ordered_warehouses:
            balances[(pid, wh.pk)] = InventoryBalance.objects.select_for_update().get(
                product_id=pid, warehouse=wh
            )

    # 3. Every line must have enough stock at the source; report all short lines at once.
    short = []
    for line in lines:
        pid = line["product"].pk
        available = balances[(pid, src_wh.pk)].quantity_on_hand
        if available < line["base_quantity"]:
            short.append(_short_stock_message(locked_products[pid], src_wh, available, line["base_quantity"]))
    if short:
        raise serializers.ValidationError({"line_items": short})

    # 4. Compute each line's movement and the new balance states.
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL stockbill.allow_inventory_mutation = 'on'")

    movements = []
    header_value = Decimal("0.00")
    for line in lines:
        pid = line["product"].pk
        base_qty = line["base_quantity"]
        source_balance = balances[(pid, src_wh.pk)]
        dest_balance = balances[(pid, dst_wh.pk)]

        src_qty = source_balance.quantity_on_hand
        src_wac = source_balance.average_cost
        unit_cost_snapshot = src_wac
        line_value = _money(base_qty * unit_cost_snapshot)
        header_value += line_value

        new_src_qty = _quantity(src_qty - base_qty)  # Decreases do not change source WAC

        dst_qty = dest_balance.quantity_on_hand
        dst_wac = dest_balance.average_cost
        new_dst_qty = _quantity(dst_qty + base_qty)
        if dst_qty <= Decimal("0.000"):
            new_dst_wac = unit_cost_snapshot
        else:
            new_dst_wac = _money((dst_qty * dst_wac + base_qty * unit_cost_snapshot) / new_dst_qty)

        source_balance._allow_service_update = True
        source_balance.quantity_on_hand = new_src_qty
        source_balance.save(update_fields=["quantity_on_hand", "average_cost", "updated_at"])

        dest_balance._allow_service_update = True
        dest_balance.quantity_on_hand = new_dst_qty
        dest_balance.average_cost = new_dst_wac
        dest_balance.save(update_fields=["quantity_on_hand", "average_cost", "updated_at"])

        movements.append(
            {
                **line,
                "product": locked_products[pid],
                "unit_cost_snapshot": unit_cost_snapshot,
                "transfer_value": line_value,
                "source_previous_quantity": src_qty,
                "source_resulting_quantity": new_src_qty,
                "source_wac": src_wac,
                "destination_previous_quantity": dst_qty,
                "destination_resulting_quantity": new_dst_qty,
                "destination_previous_wac": dst_wac,
                "destination_resulting_wac": new_dst_wac,
            }
        )

    # 5. Product cached stock (sellable warehouses only), in lock order.
    for pid in product_ids:
        product = locked_products[pid]
        product._allow_stock_cache_update = True
        product.current_stock = sellable_stock_total(product)
        product.save(update_fields=["current_stock", "updated_at"])

    # 6. Allocate sequential transfer number inside this transaction.
    trf_number = next_transfer_number(eff_date)

    # 7. Header, then one line per product.
    transfer = WarehouseTransfer.objects.create(
        transfer_number=trf_number,
        source_warehouse=src_wh,
        destination_warehouse=dst_wh,
        transfer_value=_money(header_value),
        reason=transfer_reason,
        note=transfer_note,
        effective_date=eff_date,
        created_by=created_by,
    )
    WarehouseTransferLineItem.objects.bulk_create(
        [
            WarehouseTransferLineItem(
                transfer=transfer,
                product=m["product"],
                quantity=m["quantity"],
                unit=m["unit"],
                conversion_factor=m["conversion_factor"],
                base_quantity=m["base_quantity"],
                unit_cost_snapshot=m["unit_cost_snapshot"],
                transfer_value=m["transfer_value"],
            )
            for m in movements
        ]
    )

    # 8. Two StockLedger movements per line.
    ledger_note = f"{transfer_reason}: {transfer_note}".strip(": ")
    ledger_rows = []
    for m in movements:
        ledger_rows.append(
            StockLedger(
                product=m["product"],
                warehouse=src_wh,
                quantity_change=-m["base_quantity"],
                quantity_delta=-m["base_quantity"],
                movement_type=StockLedger.WAREHOUSE_TRANSFER_OUT,
                reference=trf_number,
                reference_type="WarehouseTransfer",
                reference_id=transfer.pk,
                unit_cost=m["unit_cost_snapshot"],
                reason=f"Transfer to {dst_wh.name} - {ledger_note}".strip(" -"),
                created_by=created_by,
            )
        )
        ledger_rows.append(
            StockLedger(
                product=m["product"],
                warehouse=dst_wh,
                quantity_change=m["base_quantity"],
                quantity_delta=m["base_quantity"],
                movement_type=StockLedger.WAREHOUSE_TRANSFER_IN,
                reference=trf_number,
                reference_type="WarehouseTransfer",
                reference_id=transfer.pk,
                unit_cost=m["unit_cost_snapshot"],
                reason=f"Transfer from {src_wh.name} - {ledger_note}".strip(" -"),
                created_by=created_by,
            )
        )
    for row in ledger_rows:
        row.save()

    # 9. AuditLog: header facts plus every line's before/after state.
    AuditLog.objects.create(
        user=created_by,
        action="warehouse_transfer_created",
        entity_type="WarehouseTransfer",
        entity_id=transfer.pk,
        metadata={
            "transfer_number": trf_number,
            "source_warehouse_id": src_wh.pk,
            "source_warehouse_name": src_wh.name,
            "destination_warehouse_id": dst_wh.pk,
            "destination_warehouse_name": dst_wh.name,
            "transfer_value": str(transfer.transfer_value),
            "line_count": len(movements),
            "reason": transfer_reason,
            "note": transfer_note,
            "effective_date": str(eff_date),
            "lines": [
                {
                    "product_id": m["product"].pk,
                    "product_name": m["product"].name,
                    "quantity": str(m["quantity"]),
                    "unit": m["unit"],
                    "conversion_factor": str(m["conversion_factor"]),
                    "base_quantity": str(m["base_quantity"]),
                    "unit_cost_snapshot": str(m["unit_cost_snapshot"]),
                    "transfer_value": str(m["transfer_value"]),
                    "source_previous_quantity": str(m["source_previous_quantity"]),
                    "source_resulting_quantity": str(m["source_resulting_quantity"]),
                    "source_wac": str(m["source_wac"]),
                    "destination_previous_quantity": str(m["destination_previous_quantity"]),
                    "destination_resulting_quantity": str(m["destination_resulting_quantity"]),
                    "destination_previous_wac": str(m["destination_previous_wac"]),
                    "destination_resulting_wac": str(m["destination_resulting_wac"]),
                }
                for m in movements
            ],
        },
    )

    # 10. Idempotency Key
    if idempotency_key:
        WarehouseTransferIdempotencyKey.objects.create(
            key=idempotency_key,
            request_hash=request_hash,
            transfer=transfer,
        )

    return transfer
