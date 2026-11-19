#!/usr/bin/env bash
# Deploy / update VaderMap on the VPS (runs ON the server, from the app directory).
#
# Usually launched from your Mac with `make deploy` (deploy/remote.sh), which checks that main is pushed,
# runs the tests, then SSHes here and runs this script. First install: `make setup-vps` (deploy/setup.sh).
#
# Steps: git pull → uv sync → Postgres backup → migrations → PM2 reload → Caddy vhost → health check.
#
# Options:
#   --skip-pull     do not git pull (deploy what is checked out)
#   --no-backup     skip the pg_dump before migrating
#   --skip-caddy    do not touch /etc/caddy/sites/vadermap.caddy
#   --restart-only  only reload the app (no pull / sync / migrate / caddy)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

APP_NAME=vadermap
DO_PULL=1
DO_BACKUP=1
DO_CADDY=1
RESTART_ONLY=0
KEEP_BACKUPS=20

for arg in "$@"; do
  case "$arg" in
    --skip-pull) DO_PULL=0 ;;
    --no-backup) DO_BACKUP=0 ;;
    --skip-caddy) DO_CADDY=0 ;;
    --restart-only) RESTART_ONLY=1; DO_PULL=0; DO_BACKUP=0; DO_CADDY=0 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARN:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# Read KEY from .env without sourcing it (values may contain shell-special characters).
env_get() {
  local line
  line="$(grep -E "^[[:space:]]*$1=" .env | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"; line="${line#\"}"
  line="${line%\'}"; line="${line#\'}"
  printf '%s' "$line"
}

[[ "$(id -u)" -ne 0 ]] || die "Do not run as root/sudo (PM2 and file ownership would break). Run as the deploy user."
[[ -f .env ]] || die "Missing .env: run deploy/setup.sh first (or copy your production .env)."

export PATH="$HOME/.local/bin:$PATH"
command -v uv >/dev/null || die "uv not found: run deploy/setup.sh (installs it in ~/.local/bin)."
command -v pm2 >/dev/null || die "pm2 not found in PATH."

PORT="$(env_get PORT)"; PORT="${PORT:-8000}"
DOMAIN="$(env_get DOMAIN)"
DATABASE_URL="$(env_get DATABASE_URL)"

mkdir -p logs backups

PREV_REV="$(git rev-parse --short HEAD 2>/dev/null || echo '?')"

if [[ "$DO_PULL" -eq 1 ]]; then
  log "git pull"
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    git status --short --untracked-files=no
    die "Local changes on the server: commit them in the repo instead (or 'git stash' here)."
  fi
  git pull --ff-only
fi
NEW_REV="$(git rev-parse --short HEAD)"

if [[ "$RESTART_ONLY" -eq 0 ]]; then
  log "uv sync (locked dependencies)"
  uv sync --frozen --no-dev

  if [[ "$DO_BACKUP" -eq 1 && "$DATABASE_URL" == postgres* ]]; then
    if command -v pg_dump >/dev/null; then
      BACKUP="backups/${APP_NAME}-$(date +%Y%m%d-%H%M%S)-${PREV_REV}.sql.gz"
      log "Backup → $BACKUP"
      # pg_dump needs a plain libpq URL (no SQLAlchemy driver suffix).
      pg_dump --no-owner --no-privileges "${DATABASE_URL/+psycopg/}" | gzip > "$BACKUP"
      chmod 600 "$BACKUP"
      # Keep only the most recent backups.
      ls -1t backups/${APP_NAME}-*.sql.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm --
    else
      warn "pg_dump not found: skipping backup (sudo apt install postgresql-client)."
    fi
  fi

  log "Database migrations"
  uv run --no-sync flask --app app db upgrade
fi

if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  log "pm2 reload $APP_NAME"
  pm2 reload deploy/ecosystem.config.cjs --update-env
else
  log "pm2 start $APP_NAME (first run)"
  pm2 start deploy/ecosystem.config.cjs
  pm2 save
fi

if [[ "$DO_CADDY" -eq 1 ]]; then
  if [[ -z "$DOMAIN" ]]; then
    warn "DOMAIN not set in .env: Caddy vhost not installed."
  elif ! command -v caddy >/dev/null; then
    warn "caddy not found: vhost not installed."
  else
    TLS_CERT="$(env_get TLS_CERT)"
    TLS_KEY="$(env_get TLS_KEY)"
    if [[ -n "$TLS_CERT" && -n "$TLS_KEY" ]]; then
      TLS_LINE="tls ${TLS_CERT} ${TLS_KEY}"
      # The certificate itself is public (world-readable): warn well before it expires.
      if [[ -r "$TLS_CERT" ]] && ! openssl x509 -checkend $((30 * 86400)) -noout -in "$TLS_CERT" >/dev/null 2>&1; then
        warn "Certificate $TLS_CERT expires in less than 30 days ($(openssl x509 -enddate -noout -in "$TLS_CERT" | cut -d= -f2))."
      fi
    else
      TLS_LINE="# TLS: automatic certificate (no TLS_CERT / TLS_KEY in .env)"
    fi

    RENDERED="$(mktemp)"
    trap 'rm -f "$RENDERED"' EXIT
    sed -e "s|@DOMAIN@|${DOMAIN}|g" -e "s|@PORT@|${PORT}|g" -e "s|@TLS@|${TLS_LINE}|g" deploy/caddy/vadermap.caddy > "$RENDERED"
    SITES_DIR="${CADDY_SITES_DIR:-/etc/caddy/sites}"
    ROOT_CONFIG="${CADDY_ROOT_CONFIG:-/etc/caddy/Caddyfile}"
    TARGET="$SITES_DIR/vadermap.caddy"
    if [[ -f "$TARGET" ]] && cmp -s "$RENDERED" "$TARGET"; then
      log "Caddy vhost unchanged"
    else
      log "Installing Caddy vhost → $TARGET (sudo)"
      # Caddy runs as its own user (nginx read the key as root): it must be able to read both files,
      # otherwise `caddy validate` (run as root) passes but the reload fails.
      CADDY_USER="${CADDY_USER:-caddy}"
      if [[ -n "$TLS_CERT" && -n "$TLS_KEY" ]] && id "$CADDY_USER" >/dev/null 2>&1; then
        for f in "$TLS_CERT" "$TLS_KEY"; do
          if ! sudo -u "$CADDY_USER" test -r "$f"; then
            die "User '$CADDY_USER' cannot read $f (missing file or permissions). Fix, then redeploy:
  sudo chgrp $CADDY_USER $f && sudo chmod 640 $f"
          fi
        done
      fi
      sudo mkdir -p "$SITES_DIR"
      HAD_PREVIOUS=0
      if [[ -f "$TARGET" ]]; then
        sudo cp -p "$TARGET" "$TARGET.previous"
        HAD_PREVIOUS=1
      fi
      sudo install -m 644 "$RENDERED" "$TARGET"
      if ! sudo caddy validate --config "$ROOT_CONFIG" --adapter caddyfile >/dev/null 2>&1; then
        sudo caddy validate --config "$ROOT_CONFIG" --adapter caddyfile || true
        # Roll back so the other sites (Studasso…) keep a valid config for their own deploys.
        if [[ "$HAD_PREVIOUS" -eq 1 ]]; then
          sudo mv "$TARGET.previous" "$TARGET"
        else
          sudo rm -f "$TARGET"
        fi
        die "Caddy config invalid (see above): vhost rolled back, Caddy not reloaded. The app itself is updated."
      fi
      sudo rm -f "$TARGET.previous"
      sudo systemctl reload caddy
    fi
  fi
fi

log "Health check (http://127.0.0.1:${PORT}/)"
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/" 2>/dev/null; then
    break
  fi
  if [[ "$i" -eq 30 ]]; then
    pm2 logs "$APP_NAME" --nostream --lines 40 || true
    die "The app does not answer on port ${PORT}. Logs above; roll back with: git checkout ${PREV_REV} && ./deploy/deploy.sh --skip-pull"
  fi
  sleep 1
done

log "Done: ${PREV_REV} → ${NEW_REV}"
[[ -n "$DOMAIN" ]] && echo "https://${DOMAIN}"
