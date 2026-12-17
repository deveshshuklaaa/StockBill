"""Shared statistics aggregates (PostgreSQL)."""

from django.db.models import Aggregate, FloatField


class PercentileCont(Aggregate):
    """percentile_cont(p) WITHIN GROUP (ORDER BY expression). p is a float in [0, 1]."""

    function = "percentile_cont"
    template = "%(function)s(%(percentile)s) WITHIN GROUP (ORDER BY %(expressions)s)"
    allow_distinct = False

    def __init__(self, expression, percentile, output_field=None, **extra):
        percentile = float(percentile)
        if not 0.0 <= percentile <= 1.0:
            raise ValueError("percentile must be between 0 and 1.")
        super().__init__(expression, percentile=repr(percentile), output_field=output_field or FloatField(), **extra)
