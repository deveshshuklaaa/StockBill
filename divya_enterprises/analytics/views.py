from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser

from .params import parse_sales_trend_params
from .queries import sales_trend


class SalesTrendView(APIView):
    """Revenue/tax/qty per day, week or month (POSTED, net of credit notes)."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            from_date, to_date, granularity, warehouse = parse_sales_trend_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(sales_trend(from_date, to_date, granularity, warehouse))
