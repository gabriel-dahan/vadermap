"""Gunicorn settings (used by run.sh and by PM2 in production). Values come from the environment / .env."""
import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / '.env', override=False)

bind = f"{os.environ.get('HOST', '127.0.0.1')}:{os.environ.get('PORT', '8000')}"
workers = int(os.environ.get('WEB_CONCURRENCY', '3'))
wsgi_app = 'app:app'
proc_name = 'vadermap'

# Requests to Invader Spotter can take a few seconds; keep a comfortable margin.
timeout = 60
graceful_timeout = 20

accesslog = '-'
errorlog = '-'
loglevel = os.environ.get('LOG_LEVEL', 'info')
