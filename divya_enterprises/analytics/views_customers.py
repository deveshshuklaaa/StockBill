from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser
from customers.models import Customer

from .customer_insights import customer_insights
from .params_customers import parse_at_risk_params, parse_rfm_params
from .rfm import at_risk, rfm


class CustomerRfmView(APIView):
    """RFM scores and segments for every scored customer."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            days = parse_rfm_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(rfm(timezone.localdate(), days))


class CustomersAtRiskView(APIView):
    """Customers whose recent buying dropped against their own baseline."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        try:
            recent_weeks, drop_pct = parse_at_risk_params(request.query_params)
        except ValueError as error:
            return Response({"detail": str(error)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(at_risk(timezone.localdate(), recent_weeks, drop_pct))


class CustomerInsightsView(APIView):
    """Per-customer drill-down: orders, payment speed, cash/credit mix, trend, RFM, risk."""

    permission_classes = [IsAdminUser]

    def get(self, request, pk):
        customer = get_object_or_404(Customer, pk=pk)
        return Response(customer_insights(customer, timezone.localdate()))
