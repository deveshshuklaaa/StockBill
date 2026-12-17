from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsStaffUser

from .params import parse_warehouse
from .reorder import reorder

# name: (min, max, default)
INT_PARAMS = {
    "days": (14, 365, 90),
    "safety_days": (0, 60, 7),
    "cover_days": (7, 120, 30),
    "default_lead_days": (1, 60, 7),
}


def _parse_int(params, name):
    low, high, default = INT_PARAMS[name]
    value = params.get(name)
    if value is None or value == "":
        return default
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be an integer.")
    if not low <= number <= high:
        raise ValueError(f"{name} must be between {low} and {high}.")
    return number


class ReorderView(APIView):
    """Products at or below their reorder point, with a suggested order quantity (no money fields)."""

    permission_classes = [IsStaffUser]

    def get(self, request):
        try:
            values = {name: _parse_int(request.query_params, name) for name in INT_PARAMS}
            warehouse = parse_warehouse(request.query_params.get("warehouse"))
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(reorder(warehouse=warehouse, **values))
