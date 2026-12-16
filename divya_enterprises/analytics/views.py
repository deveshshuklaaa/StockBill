from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser

from .params import parse_margins_params, parse_sales_trend_params, parse_top_movers_params
from .queries import margins, sales_trend, top_movers


class SalesTrendView(APIView):
    """Revenue/tax/qty per day, week or month (POSTED, net of credit notes)."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            from_date, to_date, granularity, warehouse = parse_sales_trend_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(sales_trend(from_date, to_date, granularity, warehouse))


class MarginsView(APIView):
    """Gross margin per product, customer or category (POSTED, net of credit notes)."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            args = parse_margins_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(margins(*args))


class TopMoversView(APIView):
    """Top products by revenue, qty or margin with Pareto share."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            args = parse_top_movers_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(top_movers(*args))
