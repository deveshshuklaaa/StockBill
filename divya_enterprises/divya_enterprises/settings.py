import os
from pathlib import Path

from corsheaders.defaults import default_headers
from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent.parent / ".env")

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.getenv("SECRET_KEY", "django-insecure-dev-key")
DEBUG = os.getenv("DEBUG", "True").lower() == "true"

# Which installation this is. Anything other than "production" shows a red
# banner on every screen (frontend, via GET /api/meta/) so a development or
# staging copy can never be mistaken for the shop. Default is production, so
# an installation that does not set it shows nothing.
STOCKBILL_ENVIRONMENTS = ("production", "development", "staging")
STOCKBILL_ENV = (os.getenv("STOCKBILL_ENV") or "production").strip().lower()
if STOCKBILL_ENV not in STOCKBILL_ENVIRONMENTS:
    raise ImproperlyConfigured(
        f"STOCKBILL_ENV must be one of {', '.join(STOCKBILL_ENVIRONMENTS)}; got {STOCKBILL_ENV!r}."
    )
ALLOWED_HOSTS = [host.strip() for host in os.getenv("ALLOWED_HOSTS", "localhost,127.0.0.1").split(",") if host.strip()]
CORS_ALLOWED_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
]
# Idempotency-Key is sent by purchase/invoice POSTs; without it in the
# preflight allow-list the browser blocks the request as a CORS error and
# the frontend misreports it as "server could not be reached".
CORS_ALLOW_HEADERS = list(default_headers) + [
    "idempotency-key",
]
# Let the browser read the server's filename on CSV/XLSX downloads.
CORS_EXPOSE_HEADERS = ["Content-Disposition"]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "rest_framework.authtoken",
    "accounts",
    "customers",
    "inventory",
    "billing",
    "analytics",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "divya_enterprises.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "divya_enterprises.wsgi.application"
ASGI_APPLICATION = "divya_enterprises.asgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.getenv("DB_NAME", "divya_enterprises"),
        "USER": os.getenv("DB_USER", "postgres"),
        "PASSWORD": os.getenv("DB_PASSWORD", "postgres"),
        "HOST": os.getenv("DB_HOST", "localhost"),
        "PORT": os.getenv("DB_PORT", "5432"),
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Kolkata"
USE_I18N = True
USE_TZ = True

# GST document-number prefixes (CGST Rules 46(b) / 53). The full number is
# "<prefix>/<fy>/<serial>" and must stay within 16 characters; billing.numbering
# refuses to issue a number that would not.
INVOICE_NUMBER_PREFIX = os.getenv("INVOICE_NUMBER_PREFIX", "DE")
CREDIT_NOTE_NUMBER_PREFIX = os.getenv("CREDIT_NOTE_NUMBER_PREFIX", "CN")

STATIC_URL = "/static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

AUTH_USER_MODEL = "accounts.User"

# Django admin at /admin/. On here; settings_production turns it off unless
# ENABLE_DJANGO_ADMIN=True.
ENABLE_DJANGO_ADMIN = True

# Key login throttling on Cloudflare's CF-Connecting-IP header. Only safe
# behind the Cloudflare tunnel with nginx/nginx.conf, which strips the
# header on every other path (accounts/throttling.py).
TRUST_CF_CONNECTING_IP = os.getenv("TRUST_CF_CONNECTING_IP", "False").strip().lower() == "true"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework.authentication.SessionAuthentication",
        "rest_framework.authentication.TokenAuthentication",
    ],
    # Login attempts per client address, e.g. "5/min". Unset = no throttle
    # (development, tests); settings_production defaults it to 5/min.
    "DEFAULT_THROTTLE_RATES": {
        "login": os.getenv("LOGIN_THROTTLE_RATE") or None,
    },
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_PAGINATION_CLASS": "divya_enterprises.pagination.StandardPagination",
    "PAGE_SIZE": 25,
}
