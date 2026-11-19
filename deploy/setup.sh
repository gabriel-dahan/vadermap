#!/usr/bin/env bash
# First-time installation of VaderMap on the VPS (runs ON the server, from the app directory).
# Usually launched from your Mac with `make setup-vps` (clones the repo first). Safe to re-run:
# every step checks what already exists.
#
#   1. installs uv (in ~/.local/bin, no sudo) if missing
#   2. creates .env (reuses SECRET / MASTER_KEY from the old install if found, picks a free PORT)
#   3. creates the PostgreSQL role + database (sudo -u postgres) and writes DATABASE_URL
#   4. installs dependencies and runs the migrations
#   5. offers to import the old SQLite database
#   6. runs deploy.sh (PM2 + Caddy + health check)
#
# Environment overrides: DOMAIN, OLD_APP_DIR, DB_NAME, DB_USER, DB_HOST, DB_PORT, TLS_CERT, TLS_KEY.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DOMAIN="${DOMAIN:-vadermap.gabrieldahan.me}"
OLD_APP_DIR="${OLD_APP_DIR:-/var/www/gabrieldahan.me/vadermap}"
OLD_SQLITE="$OLD_APP_DIR/instance/db.sqlite"
DB_NAME="${DB_NAME:-vadermap}"
DB_USER="${DB_USER:-vadermap}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"
# Existing certificate for *.gabrieldahan.me (previously used by nginx). Ignored if the files don't exist.
TLS_CERT="${TLS_CERT:-/etc/ssl/cert-gabrieldahan.me.pem}"
TLS_KEY="${TLS_KEY:-/etc/ssl/cert-gabrieldahan.me-pvkey.pem}"

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARN:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
confirm() { local reply; read -r -p "$1 [Y/n] " reply; [[ -z "$reply" || "$reply" =~ ^[YyOo] ]]; }

# Read KEY from an env file without sourcing it.
env_get() {
  local file="$1" key="$2" line
  [[ -f "$file" ]] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"; line="${line#\"}"
  line="${line%\'}"; line="${line#\'}"
  printf '%s' "$line"
}

port_in_use() { ss -Htln "sport = :$1" 2>/dev/null | grep -q .; }

# psql as the postgres superuser, from a directory it can read.
pg_super() { (cd /tmp && sudo -u postgres psql -p "$DB_PORT" -v ON_ERROR_STOP=1 -X -q "$@"); }

[[ "$(id -u)" -ne 0 ]] || die "Do not run as root/sudo. Run as the deploy user (sudo is asked when needed)."

export PATH="$HOME/.local/bin:$PATH"

# 1. uv ---------------------------------------------------------------------------------------------------------
if ! command -v uv >/dev/null; then
  log "Installing uv (~/.local/bin)"
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi
uv --version
command -v pm2 >/dev/null || die "pm2 not found in PATH (it is installed for Studasso: check 'bash -lc \"which pm2\"')."
command -v psql >/dev/null || die "psql not found: is PostgreSQL installed on this server?"

# 2. .env -------------------------------------------------------------------------------------------------------
if [[ ! -f .env ]]; then
  log "Creating .env"
  SECRET="$(env_get "$OLD_APP_DIR/.env" SECRET)"
  MASTER_KEY="$(env_get "$OLD_APP_DIR/.env" MASTER_KEY)"
  if [[ -n "$SECRET" && -n "$MASTER_KEY" ]]; then
    echo "Reusing SECRET and MASTER_KEY from $OLD_APP_DIR/.env (sessions and the guest key stay the same)."
  else
    SECRET="${SECRET:-$(openssl rand -hex 32)}"
    if [[ -z "$MASTER_KEY" ]]; then
      MASTER_KEY="$(openssl rand -hex 8)"
      echo "New MASTER_KEY (give it to guests so they can sign up): $MASTER_KEY"
    fi
  fi

  PORT=8000
  while port_in_use "$PORT"; do PORT=$((PORT + 1)); done
  echo "App port: $PORT"

  umask 077
  cat > .env <<EOF
# VaderMap production settings (created by deploy/setup.sh). Never commit this file.
SECRET=$SECRET
MASTER_KEY=$MASTER_KEY

# gunicorn listens on 127.0.0.1:PORT; Caddy proxies $DOMAIN to it.
PORT=$PORT
WEB_CONCURRENCY=3
DOMAIN=$DOMAIN
TRUST_PROXY=1
EOF
  umask 022
else
  echo ".env already exists: keeping it."
fi
chmod 600 .env

if [[ -z "$(env_get .env TLS_CERT)" ]]; then
  # -e works on the key even if it is root-only, as long as its directory is listable (/etc/ssl is).
  if [[ -e "$TLS_CERT" && -e "$TLS_KEY" ]]; then
    echo "Using the existing certificate $TLS_CERT for Caddy."
    printf '\n# Own certificate for Caddy (remove both lines to let Caddy get one automatically)\nTLS_CERT=%s\nTLS_KEY=%s\n' \
      "$TLS_CERT" "$TLS_KEY" >> .env
  else
    echo "No certificate at $TLS_CERT: Caddy will obtain one automatically."
  fi
fi

# 3. PostgreSQL -------------------------------------------------------------------------------------------------
if [[ -z "$(env_get .env DATABASE_URL)" ]]; then
  log "PostgreSQL: role '$DB_USER' and database '$DB_NAME' (sudo -u postgres)"
  DB_PASSWORD="$(openssl rand -hex 24)"
  if [[ "$(pg_super -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$DB_USER'")" == "1" ]]; then
    echo "Role exists: setting a new password."
    pg_super -v pw="$DB_PASSWORD" <<SQL
ALTER ROLE "$DB_USER" WITH LOGIN PASSWORD :'pw';
SQL
  else
    pg_super -v pw="$DB_PASSWORD" <<SQL
CREATE ROLE "$DB_USER" WITH LOGIN PASSWORD :'pw';
SQL
  fi
  if [[ "$(pg_super -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'")" != "1" ]]; then
    (cd /tmp && sudo -u postgres createdb -p "$DB_PORT" -O "$DB_USER" "$DB_NAME")
  fi
  printf '\n# PostgreSQL (system server)\nDATABASE_URL=postgresql+psycopg://%s:%s@%s:%s/%s\n' \
    "$DB_USER" "$DB_PASSWORD" "$DB_HOST" "$DB_PORT" "$DB_NAME" >> .env
else
  echo "DATABASE_URL already set in .env."
fi

# 4. Dependencies + schema --------------------------------------------------------------------------------------
log "uv sync"
uv sync --frozen --no-dev

log "Checking the database connection"
uv run --no-sync python -c "
from src import __app__, db
with __app__.app_context():
    db.session.execute(db.text('SELECT 1'))
    print('OK:', db.engine.url.render_as_string(hide_password=True))
"

log "Database migrations"
uv run --no-sync flask --app app db upgrade

# 5. Old SQLite data --------------------------------------------------------------------------------------------
USERS_COUNT="$(uv run --no-sync python -c "
from src import __app__, db
from src.models import User
with __app__.app_context():
    print(db.session.scalar(db.select(db.func.count(User.id))))
")"
if [[ -f "$OLD_SQLITE" && "$USERS_COUNT" == "0" ]]; then
  log "Old SQLite database found: $OLD_SQLITE"
  uv run --no-sync python deploy/import_sqlite.py "$OLD_SQLITE" --dry-run
  if confirm "Import this data into PostgreSQL?"; then
    uv run --no-sync python deploy/import_sqlite.py "$OLD_SQLITE"
  fi
elif [[ "$USERS_COUNT" != "0" ]]; then
  echo "Database already has $USERS_COUNT user(s): no import."
else
  warn "No old SQLite database at $OLD_SQLITE (set OLD_APP_DIR=…). Import later with: uv run python deploy/import_sqlite.py <file>"
fi

# 6. Start ------------------------------------------------------------------------------------------------------
log "Starting (deploy.sh --skip-pull)"
./deploy/deploy.sh --skip-pull --no-backup

cat <<EOF

Setup complete.
  - DNS: an A record for $DOMAIN must point to this server.
  - Reboot persistence: if 'pm2 startup' was never run on this server, run it once (it prints a sudo command).
  - Next deploys, from your Mac: make deploy
EOF
