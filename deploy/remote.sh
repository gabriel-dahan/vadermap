#!/usr/bin/env bash
# Run from your Mac: deploys VaderMap to the VPS over SSH (one SSH connection, so one password prompt).
#
#   deploy/remote.sh deploy [--skip-tests] [deploy.sh options…]   checks, tests, then runs deploy/deploy.sh on the VPS
#   deploy/remote.sh setup                                        first install (clone + deploy/setup.sh)
#   deploy/remote.sh status | logs | ssh                          pm2 status / live logs / shell in the app dir
#
# Settings: deploy/.deploy.env (git-ignored, see deploy/.deploy.env.example).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[[ -f deploy/.deploy.env ]] || die "Missing deploy/.deploy.env (copy deploy/.deploy.env.example and fill VPS_HOST)."
# shellcheck disable=SC1091
source deploy/.deploy.env
: "${VPS_HOST:?VPS_HOST must be set in deploy/.deploy.env}"
APP_DIR="${APP_DIR:-/var/www/vadermap}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-vadermap.gabrieldahan.me}"
REPO_URL="${REPO_URL:-$(git remote get-url origin)}"

# Reuse a single SSH connection for the whole run (password / key asked only once).
mkdir -p "$HOME/.ssh/sockets"
SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=$HOME/.ssh/sockets/%C" -o ControlPersist=120)

remote() {
  # Login shell so PATH includes pm2 / node / ~/.local/bin like an interactive session.
  ssh "${SSH_OPTS[@]}" -t "$VPS_HOST" "bash -lc $(printf '%q' "$1")"
}

quote_args() { local out="" a; for a in "$@"; do out+=" $(printf '%q' "$a")"; done; printf '%s' "$out"; }

preflight() {
  local skip_tests="$1"
  log "Checking the local repository"
  local current
  current="$(git rev-parse --abbrev-ref HEAD)"
  [[ "$current" == "$BRANCH" ]] || die "You are on '$current': deploys ship '$BRANCH' (git switch $BRANCH)."
  if [[ -n "$(git status --porcelain)" ]]; then
    git status --short
    die "Uncommitted changes: commit (and push) them first; the server deploys what is on origin/$BRANCH."
  fi

  git fetch --quiet origin "$BRANCH"
  local ahead behind
  read -r behind ahead < <(git rev-list --left-right --count "origin/$BRANCH...HEAD")
  if [[ "$behind" -gt 0 ]]; then
    die "Local $BRANCH is $behind commit(s) behind origin/$BRANCH: git pull first."
  fi
  if [[ "$ahead" -gt 0 ]]; then
    git log --oneline "origin/$BRANCH..HEAD"
    local reply
    read -r -p "These $ahead commit(s) are not pushed. Push to origin/$BRANCH now? [y/N] " reply
    [[ "$reply" =~ ^[YyOo] ]] || die "Aborted: the server can only deploy pushed commits."
    git push origin "$BRANCH"
  fi

  if [[ "$skip_tests" -eq 0 ]]; then
    log "Running tests"
    uv run pytest -q || die "Tests failed: nothing deployed (use --skip-tests to bypass)."
  fi
}

cmd="${1:-}"; shift || true

case "$cmd" in
  deploy)
    skip_tests=0
    args=()
    for a in "$@"; do
      if [[ "$a" == "--skip-tests" ]]; then skip_tests=1; else args+=("$a"); fi
    done
    preflight "$skip_tests"
    log "Deploying $(git rev-parse --short HEAD) to $VPS_HOST:$APP_DIR"
    remote "cd $(printf '%q' "$APP_DIR") && ./deploy/deploy.sh$(quote_args "${args[@]+"${args[@]}"}")"
    log "Public check: https://$DOMAIN/"
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/" || true)"
    if [[ "$code" == "200" ]]; then
      echo "OK (HTTP $code)"
    else
      echo "HTTP ${code:-000} from https://$DOMAIN/: check DNS / Caddy (the app itself answered on the server)."
    fi
    ;;
  setup)
    preflight 1
    log "First install on $VPS_HOST:$APP_DIR"
    remote "set -e
      if [ ! -d $(printf '%q' "$APP_DIR")/.git ]; then
        parent=\$(dirname $(printf '%q' "$APP_DIR"))
        if [ ! -w \"\$parent\" ] && [ ! -d $(printf '%q' "$APP_DIR") ]; then
          echo 'Creating $APP_DIR (sudo)'
          sudo mkdir -p $(printf '%q' "$APP_DIR") && sudo chown \"\$(id -un):\$(id -gn)\" $(printf '%q' "$APP_DIR")
        fi
        git clone --branch $(printf '%q' "$BRANCH") $(printf '%q' "$REPO_URL") $(printf '%q' "$APP_DIR")
      fi
      cd $(printf '%q' "$APP_DIR") && git pull --ff-only && DOMAIN=$(printf '%q' "$DOMAIN") ./deploy/setup.sh"
    ;;
  status)
    remote "pm2 describe vadermap | sed -n '1,25p'; cd $(printf '%q' "$APP_DIR") && echo && git log -1 --format='Deployed: %h %s (%cr)'"
    ;;
  logs)
    remote "pm2 logs vadermap --lines 100"
    ;;
  ssh)
    remote "cd $(printf '%q' "$APP_DIR") && exec bash -l"
    ;;
  *)
    sed -n '2,9p' "$0"
    exit 1
    ;;
esac
