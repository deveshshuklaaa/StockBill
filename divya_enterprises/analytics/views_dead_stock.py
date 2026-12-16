from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser

from .dead_stock import dead_stock
from .params import parse_warehouse

MIN_DAYS = 7
MAX_DAYS = 730
DEFAULT_DAYS = 90


def _parse_days(value):
    if value is None or value == "":
        return DEFAULT_DAYS
    try:
        days = int(value)
    except (TypeError, ValueError):
        raise ValueError("days must be an integer.")
    if not MIN_DAYS <= days <= MAX_DAYS:
        raise ValueError(f"days must be between {MIN_DAYS} and {MAX_DAYS}.")
    return days


class DeadStockView(APIView):
    """In-stock products that have not sold for N days (admin-only: shows cost)."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            days = _parse_days(request.query_params.get("days"))
            warehouse = parse_warehouse(request.query_params.get("warehouse"))
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(dead_stock(days, warehouse))
