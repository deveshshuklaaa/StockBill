"""Query-parameter parsing for analytics endpoints.

Every failure raises ValueError(message); views turn it into 400 {"detail": message}.
"""

from datetime import date, timedelta

from django.utils import timezone

from inventory.models import Warehouse

GRANULARITIES = ("day", "week", "month")
MIN_DATE = date(2000, 1, 1)
MAX_FUTURE_DAYS = 366


def parse_date(value, name):
    if value is None or value == "":
        return None
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must use YYYY-MM-DD format.")


def parse_warehouse(value):
    if value is None or value == "":
        return None
    try:
        warehouse_id = int(value)
    except (TypeError, ValueError):
        raise ValueError("warehouse must be an integer id.")
    warehouse = Warehouse.objects.filter(pk=warehouse_id).first()
    if warehouse is None:
        raise ValueError("warehouse does not exist.")
    return warehouse


def parse_sales_trend_params(query_params):
    """Return (from_date, to_date, granularity, warehouse_or_None)."""
    today = timezone.localdate()
    from_date = parse_date(query_params.get("from"), "from") or today - timedelta(days=89)
    to_date = parse_date(query_params.get("to"), "to") or today
    min_date = MIN_DATE
    max_date = today + timedelta(days=MAX_FUTURE_DAYS)
    for name, value in (("from", from_date), ("to", to_date)):
        if value < min_date or value > max_date:
            raise ValueError(
                f"{name} must be between {min_date.isoformat()} and {max_date.isoformat()}."
            )
    if from_date > to_date:
        raise ValueError("from must be on or before to.")

    span_days = (to_date - from_date).days + 1
    granularity = query_params.get("granularity")
    if not granularity:
        granularity = "day" if span_days <= 31 else "week" if span_days <= 183 else "month"
    elif granularity not in GRANULARITIES:
        raise ValueError("granularity must be one of: day, week, month.")
    if granularity == "day" and span_days > 366:
        raise ValueError("granularity=day supports a span of at most 366 days.")
    if granularity == "week" and span_days > 3660:
        raise ValueError("granularity=week supports a span of at most 3660 days.")

    warehouse = parse_warehouse(query_params.get("warehouse"))
    return from_date, to_date, granularity, warehouse
