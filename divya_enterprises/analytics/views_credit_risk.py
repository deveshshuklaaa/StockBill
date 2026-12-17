"""Credit-risk score endpoints (display only). See API.md Phase 4."""

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminUser, IsStaffUser
from customers.models import Customer

from .credit_risk import credit_risk, credit_risk_band


def _get_customer(pk):
    return Customer.objects.filter(pk=pk).first()


def _not_found():
    return Response({"detail": "Customer not found."}, status=status.HTTP_404_NOT_FOUND)


class CustomerCreditRiskView(APIView):
    permission_classes = [IsAdminUser]

    def get(self, request, pk):
        customer = _get_customer(pk)
        if customer is None:
            return _not_found()
        return Response(credit_risk(customer))


class CustomerCreditRiskBandView(APIView):
    permission_classes = [IsStaffUser]

    def get(self, request, pk):
        customer = _get_customer(pk)
        if customer is None:
            return _not_found()
        return Response({"customer_id": customer.id, "band": credit_risk_band(customer)})
