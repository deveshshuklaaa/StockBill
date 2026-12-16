from django.conf import settings
from django.contrib import admin
from django.urls import include, path

from .meta import meta

urlpatterns = [
    path("api/meta/", meta, name="meta"),
    path("api/", include("accounts.urls")),
    path("api/", include("customers.urls")),
    path("api/", include("inventory.urls")),
    path("api/", include("billing.urls")),
    path("api/analytics/", include("analytics.urls")),
]

# Off in production unless ENABLE_DJANGO_ADMIN=True (settings_production).
if settings.ENABLE_DJANGO_ADMIN:
    urlpatterns.insert(0, path("admin/", admin.site.urls))
