from django.urls import path

from .views import MarginsView, SalesTrendView, TopMoversView
from .views_dead_stock import DeadStockView
from .views_receivables import ReceivablesAgingView

urlpatterns = [
    path("sales-trend/", SalesTrendView.as_view(), name="analytics-sales-trend"),
    path("margins/", MarginsView.as_view(), name="analytics-margins"),
    path("top-movers/", TopMoversView.as_view(), name="analytics-top-movers"),
    path("receivables-aging/", ReceivablesAgingView.as_view(), name="analytics-receivables-aging"),
    path("dead-stock/", DeadStockView.as_view(), name="analytics-dead-stock"),
]
