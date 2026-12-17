"""GET /api/analytics/anomalies/ (admin-only). See API.md, "Unusual entries"."""

import math

from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser

from .anomalies import FLAG_TYPES, anomalies
from .params import _parse_window


def _parse_anomalies_params(query_params):
    from_date, to_date = _parse_window(query_params, 29)
    if (to_date - from_date).days + 1 > 366:
        raise ValueError("The date range may be at most 366 days.")
    raw = query_params.get("sensitivity")
    if raw is None or raw == "":
        sensitivity = 3.0
    else:
        try:
            sensitivity = float(raw)
        except (TypeError, ValueError):
            raise ValueError("sensitivity must be a number between 1.0 and 5.0.")
        if not math.isfinite(sensitivity) or not 1.0 <= sensitivity <= 5.0:
            raise ValueError("sensitivity must be a number between 1.0 and 5.0.")
    flag_type = query_params.get("type") or None
    if flag_type is not None and flag_type not in FLAG_TYPES:
        raise ValueError(f"type must be one of: {', '.join(FLAG_TYPES)}.")
    return from_date, to_date, sensitivity, flag_type


class AnomaliesView(APIView):
    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            from_date, to_date, sensitivity, flag_type = _parse_anomalies_params(request.query_params)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response(anomalies(from_date, to_date, sensitivity, flag_type))
