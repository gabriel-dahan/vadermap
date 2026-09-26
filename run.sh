#!/usr/bin/env sh
set -e

if [ -f .venv/bin/activate ]; then
    . ./.venv/bin/activate
fi

exec python -m gunicorn --workers=5 --bind=127.0.0.1:8000 app:app
