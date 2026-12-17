from django.urls import path

from .views import MarginsView, SalesTrendView, TopMoversView
from .views_customers import CustomerInsightsView, CustomerRfmView, CustomersAtRiskView
from .views_dead_stock import DeadStockView
from .views_anomalies import AnomaliesView
from .views_credit_risk import CustomerCreditRiskBandView, CustomerCreditRiskView
from .views_receivables import ReceivablesAgingView
from .views_reorder import ReorderView

urlpatterns = [
    path("sales-trend/", SalesTrendView.as_view(), name="analytics-sales-trend"),
    path("margins/", MarginsView.as_view(), name="analytics-margins"),
    path("top-movers/", TopMoversView.as_view(), name="analytics-top-movers"),
    path("receivables-aging/", ReceivablesAgingView.as_view(), name="analytics-receivables-aging"),
    path("dead-stock/", DeadStockView.as_view(), name="analytics-dead-stock"),
    path("customers/rfm/", CustomerRfmView.as_view(), name="analytics-customers-rfm"),
    path("customers/at-risk/", CustomersAtRiskView.as_view(), name="analytics-customers-at-risk"),
    path("customers/<int:pk>/insights/", CustomerInsightsView.as_view(), name="analytics-customer-insights"),
    path("reorder/", ReorderView.as_view(), name="analytics-reorder"),
    path("anomalies/", AnomaliesView.as_view(), name="analytics-anomalies"),
    path("customers/<int:pk>/credit-risk/", CustomerCreditRiskView.as_view(), name="analytics-customer-credit-risk"),
    path(
        "customers/<int:pk>/credit-risk-band/",
        CustomerCreditRiskBandView.as_view(),
        name="analytics-customer-credit-risk-band",
    ),
]
