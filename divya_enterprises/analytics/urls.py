from django.urls import path

from .views import SalesTrendView

urlpatterns = [
    path("sales-trend/", SalesTrendView.as_view(), name="analytics-sales-trend"),
]
