from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser

from .receivables import receivables_aging


def _parse_dso_days(params):
    raw = params.get("dso_days")
    if raw in (None, ""):
        return 90
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        raise ValueError("dso_days must be an integer between 30 and 365.")
    if not 30 <= value <= 365:
        raise ValueError("dso_days must be an integer between 30 and 365.")
    return value


class ReceivablesAgingView(APIView):
    """Open receivables per customer aged into buckets, plus DSO."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            dso_days = _parse_dso_days(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(receivables_aging(dso_days))
