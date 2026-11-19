#!/usr/bin/env sh
# Production-like local run (gunicorn). Settings: gunicorn.conf.py + .env (PORT, WEB_CONCURRENCY…).
set -e
cd "$(dirname "$0")"

if [ -f .venv/bin/activate ]; then
    . ./.venv/bin/activate
fi

exec python -m gunicorn -c gunicorn.conf.py
