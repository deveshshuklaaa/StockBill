"""Production settings for the Docker / cloud deployment (docker-compose.prod.yml).

Selected with DJANGO_SETTINGS_MODULE=divya_enterprises.settings_production
(set in Dockerfile.prod). The development PC and the shop PC keep using
divya_enterprises.settings unchanged.

Every value comes from the environment (.env.production, see
.env.production.example). Startup fails closed on a missing or placeholder
secret, DEBUG on, or no ALLOWED_HOSTS.
"""

import os
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

from .settings import *  # noqa: F401,F403
from .settings import REST_FRAMEWORK, STOCKBILL_ENV


def env_bool(name, default=False):
    value = os.getenv(name)
    if value is None or not value.strip():
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def env_list(name, default=""):
    """Comma-separated env value as a list; an explicitly empty value gives []."""
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


def env_int(name, default):
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        return int(value)
    except ValueError as exc:
        raise ImproperlyConfigured(f"{name} must be a whole number, got {value!r}.") from exc


def env_required(name):
    value = os.getenv(name, "").strip()
    if not value:
        raise ImproperlyConfigured(f"{name} must be set in production (.env.production).")
    return value


# ---- Core
DEBUG = env_bool("DEBUG", False)
if DEBUG:
    raise ImproperlyConfigured("DEBUG must be False with settings_production.")

INSECURE_SECRET_KEYS = {"django-insecure-dev-key", "change-me-to-a-long-random-string"}
SECRET_KEY = env_required("SECRET_KEY")
if SECRET_KEY in INSECURE_SECRET_KEYS or len(SECRET_KEY) < 40:
    raise ImproperlyConfigured("SECRET_KEY is a placeholder or shorter than 40 characters.")

if STOCKBILL_ENV != "production" and not env_bool("ALLOW_NON_PRODUCTION_ENV", False):
    # A staging copy may run this stack, but only on purpose.
    raise ImproperlyConfigured("STOCKBILL_ENV must be 'production' (or set ALLOW_NON_PRODUCTION_ENV=True).")

ALLOWED_HOSTS = env_list("ALLOWED_HOSTS")
if not ALLOWED_HOSTS:
    raise ImproperlyConfigured("ALLOWED_HOSTS must be set in production.")
CSRF_TRUSTED_ORIGINS = env_list("CSRF_TRUSTED_ORIGINS")
# Frontend and API share one origin behind nginx, so CORS is off by default.
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS")

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": env_required("DB_NAME"),
        "USER": env_required("DB_USER"),
        "PASSWORD": env_required("DB_PASSWORD"),
        "HOST": os.getenv("DB_HOST", "db"),
        "PORT": os.getenv("DB_PORT", "5432"),
        "CONN_MAX_AGE": env_int("DB_CONN_MAX_AGE", 60),
        "CONN_HEALTH_CHECKS": True,
    }
}

# ---- Static and media (collected / written into volumes nginx serves)
STATIC_ROOT = Path(os.getenv("STATIC_ROOT", "/app/staticfiles"))
MEDIA_URL = "/media/"
MEDIA_ROOT = Path(os.getenv("MEDIA_ROOT", "/app/media"))

# ---- Admin, throttling, cache
ENABLE_DJANGO_ADMIN = env_bool("ENABLE_DJANGO_ADMIN", False)
TRUST_CF_CONNECTING_IP = env_bool("TRUST_CF_CONNECTING_IP", False)

# Shared by all Gunicorn workers, so the login throttle counts every attempt
# once. The table is created by "manage.py createcachetable" on web start.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "stockbill_cache",
    }
}

REST_FRAMEWORK = {
    **REST_FRAMEWORK,
    "DEFAULT_THROTTLE_RATES": {
        **REST_FRAMEWORK.get("DEFAULT_THROTTLE_RATES", {}),
        "login": os.getenv("LOGIN_THROTTLE_RATE") or "5/min",
    },
    # 0 = key on REMOTE_ADDR and ignore X-Forwarded-For entirely (DRF's own
    # default, None, keys on the whole client-supplied X-Forwarded-For, so
    # anyone could pick a fresh bucket per request). Behind Cloudflare the
    # real client comes from CF-Connecting-IP (TRUST_CF_CONNECTING_IP).
    "NUM_PROXIES": env_int("NUM_PROXIES", 0),
}

# ---- Security headers. TLS ends at Cloudflare, so SECURE_SSL_REDIRECT stays
# off (Django only ever sees plain HTTP from nginx; a redirect would loop).
SECURE_SSL_REDIRECT = False
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
# nginx passes on the scheme Cloudflare saw (X-Forwarded-Proto: https).
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
# Start short; raise (e.g. 31536000) once the domain has run on HTTPS without trouble.
SECURE_HSTS_SECONDS = env_int("SECURE_HSTS_SECONDS", 3600)
SECURE_HSTS_INCLUDE_SUBDOMAINS = env_bool("SECURE_HSTS_INCLUDE_SUBDOMAINS", False)
SECURE_HSTS_PRELOAD = False

# ---- Logging: warnings and 5xx tracebacks to stderr ("docker compose logs").
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {
        "stderr": {"class": "logging.StreamHandler", "level": os.getenv("LOG_LEVEL", "WARNING").upper()},
    },
    "root": {"handlers": ["stderr"], "level": "WARNING"},
    "loggers": {"django.request": {"level": "ERROR"}},
}
