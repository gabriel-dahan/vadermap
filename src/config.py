"""Application configuration, read from environment variables (and `.env` at the project root).

Real environment variables win over `.env`, so tests / PM2 / CI can override anything.

Variables:
    SECRET          Flask secret key (required).
    MASTER_KEY      Key guests must provide to create an account (required).
    DATABASE_URL    SQLAlchemy URL. `postgresql://…` is rewritten to use psycopg 3.
                    Legacy name `DB_URI` is still accepted. Default: sqlite:///db.sqlite (in instance/).
    VERSION         Version label shown in the footer. Default: "V" + package version.
    TRUST_PROXY     1 when running behind a reverse proxy (Caddy) over HTTPS: trusts X-Forwarded-*
                    headers and marks cookies as Secure.
"""
import os
from importlib.metadata import PackageNotFoundError, version as pkg_version
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent

load_dotenv(BASE_DIR / '.env', override=False)


class ConfigError(RuntimeError):
    pass


def _required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise ConfigError(f'Missing required setting {name!r} (set it in .env or the environment).')
    return value


def _flag(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {'1', 'true', 'yes', 'on'}


def normalize_database_url(url: str) -> str:
    """Use the psycopg 3 driver for PostgreSQL URLs (SQLAlchemy defaults to psycopg2)."""
    for prefix in ('postgres://', 'postgresql://'):
        if url.startswith(prefix):
            return 'postgresql+psycopg://' + url[len(prefix):]
    return url


def _app_version() -> str:
    if env_version := os.environ.get('VERSION'):
        return env_version
    try:
        return 'V' + pkg_version('vadermap')
    except PackageNotFoundError:
        return 'dev'


def load_config() -> dict:
    database_url = normalize_database_url(
        os.environ.get('DATABASE_URL') or os.environ.get('DB_URI') or 'sqlite:///db.sqlite'
    )
    trust_proxy = _flag('TRUST_PROXY')

    config = {
        'SECRET_KEY': _required('SECRET'),
        'MASTER_KEY': _required('MASTER_KEY'),
        'VERSION': _app_version(),
        'TRUST_PROXY': trust_proxy,
        'SQLALCHEMY_DATABASE_URI': database_url,
        'SQLALCHEMY_ENGINE_OPTIONS': {'pool_pre_ping': True},
        'SESSION_COOKIE_SAMESITE': 'Lax',
        'SESSION_COOKIE_SECURE': trust_proxy,
        'REMEMBER_COOKIE_SECURE': trust_proxy,
        'REMEMBER_COOKIE_SAMESITE': 'Lax',
    }
    return config
