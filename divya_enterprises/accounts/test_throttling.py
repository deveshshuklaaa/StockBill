"""Login throttle on /api/auth/token/, keyed on CF-Connecting-IP behind Cloudflare."""

import os
import subprocess
import sys

from django.conf import settings
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.settings import api_settings
from rest_framework.throttling import SimpleRateThrottle

from accounts.models import User

LOGIN_URL = "/api/auth/token/"


def with_login_rate(rate):
    return override_settings(
        REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": {"login": rate}}
    )


class LoginThrottleTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User.objects.create_user(username="throttle-user", password="Right-pass-123!", role="staff")

    def setUp(self):
        cache.clear()
        # THROTTLE_RATES is read once at import; each test points it at the
        # overridden settings and tearDown puts the original back.
        self._rates = SimpleRateThrottle.THROTTLE_RATES

    def tearDown(self):
        SimpleRateThrottle.THROTTLE_RATES = self._rates
        cache.clear()

    def login(self, password="wrong-pass", **headers):
        return self.client.post(LOGIN_URL, {"username": "throttle-user", "password": password}, **headers)

    def test_no_rate_configured_means_no_throttle(self):
        with with_login_rate(None):
            SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
            statuses = {self.login().status_code for _ in range(8)}
        self.assertEqual(statuses, {400})

    def test_good_login_still_returns_a_token(self):
        with with_login_rate("3/min"):
            SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
            response = self.login(password="Right-pass-123!")
        self.assertEqual(response.status_code, 200)
        self.assertIn("token", response.json())

    @override_settings(TRUST_CF_CONNECTING_IP=True)
    def test_cf_connecting_ip_gets_its_own_bucket_when_trusted(self):
        with with_login_rate("3/min"):
            SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
            first = [self.login(HTTP_CF_CONNECTING_IP="203.0.113.7").status_code for _ in range(4)]
            other = self.login(HTTP_CF_CONNECTING_IP="198.51.100.9").status_code
        self.assertEqual(first, [400, 400, 400, 429])
        self.assertEqual(other, 400)

    @override_settings(TRUST_CF_CONNECTING_IP=False)
    def test_cf_connecting_ip_is_ignored_when_not_trusted(self):
        with with_login_rate("3/min"):
            SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
            statuses = [
                self.login(HTTP_CF_CONNECTING_IP=f"203.0.113.{n}").status_code for n in range(4)
            ]
        self.assertEqual(statuses, [400, 400, 400, 429])


PROBE = (
    "import django, os; os.environ['DJANGO_SETTINGS_MODULE']='divya_enterprises.settings_production'; "
    "from django.conf import settings; "
    "print(settings.DEBUG, settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']['login'], settings.ENABLE_DJANGO_ADMIN)"
)

GOOD_ENV = {
    "SECRET_KEY": "k" * 50,
    "DEBUG": "False",
    "STOCKBILL_ENV": "production",
    "ALLOWED_HOSTS": "app.stockbill.app",
    "DB_NAME": "x",
    "DB_USER": "x",
    "DB_PASSWORD": "x",
}


def load_production_settings(**overrides):
    env = {**os.environ, **GOOD_ENV, **overrides}
    env.pop("LOGIN_THROTTLE_RATE", None)
    return subprocess.run(
        [sys.executable, "-c", PROBE], cwd=settings.BASE_DIR, env=env,
        capture_output=True, text=True, timeout=60,
    )


class ProductionSettingsTests(SimpleTestCase):
    def test_loads_with_good_env(self):
        result = load_production_settings()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.split(), ["False", "5/min", "False"])

    def test_refuses_placeholder_secret_key(self):
        result = load_production_settings(SECRET_KEY="change-me-to-a-long-random-string")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SECRET_KEY", result.stderr)

    def test_refuses_debug_on(self):
        result = load_production_settings(DEBUG="True")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("DEBUG must be False", result.stderr)
