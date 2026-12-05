#!/bin/sh
# StockBill web container start: migrate, cache table, static files, then
# hand over to the CMD (gunicorn). Any failure stops the container, so a bad
# migration never leaves a half-started app serving requests.
set -eu

cd /app/divya_enterprises

echo "web: applying migrations"
python manage.py migrate --noinput

# Login throttle counts live in the database cache (settings_production).
python manage.py createcachetable

echo "web: collecting static files"
python manage.py collectstatic --noinput --verbosity 0

exec "$@"
