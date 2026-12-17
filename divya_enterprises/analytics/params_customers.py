"""Query-parameter parsing for the Phase 2 customer endpoints.

Every failure raises ValueError(message); views turn it into 400 {"detail": message}.
"""


def _int_param(query_params, name, low, high, default):
    raw = query_params.get(name)
    if raw is None:
        return default
    message = f"{name} must be an integer between {low} and {high}."
    text = str(raw).strip()
    # Reject empty, signs/underscores/unicode digits that int() would tolerate.
    if not (text.isascii() and text.isdigit()):
        raise ValueError(message)
    value = int(text)
    if not low <= value <= high:
        raise ValueError(message)
    return value


def parse_rfm_params(query_params):
    """Return days."""
    return _int_param(query_params, "days", 90, 730, 365)


def parse_at_risk_params(query_params):
    """Return (recent_weeks, drop_pct)."""
    return (
        _int_param(query_params, "recent_weeks", 4, 26, 8),
        _int_param(query_params, "drop_pct", 10, 90, 50),
    )
