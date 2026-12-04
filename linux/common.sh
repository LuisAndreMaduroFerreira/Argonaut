#!/usr/bin/env bash
# Shared by the scripts in linux/: where things are, the settings from ubuntu.env, and a few
# helpers. Not run on its own.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/linux/ubuntu.env"
# The data volume has the same name as on the Windows PC: docker-compose.yml pins the
# project name, so after a switch-over the whole app runs here on the copy as it is.
VOLUME="knowledge-vault_argonaut-db-data"
POSTGRES_IMAGE="postgres:16-alpine"

say() { printf '%s\n' "$*"; }
step() { printf '\n\033[36m== %s\033[0m\n' "$*"; }
die() { printf 'argonaut: %s\n' "$*" >&2; exit 1; }

ask() {
  local answer
  read -r -p "$1 [y/N] " answer
  [[ "$answer" =~ ^([yY]|[yY]es|[sS]|[sS]im)$ ]]
}

load_config() {
  [ -f "$CONFIG" ] || die "No $CONFIG. Copy share/ubuntu.env from the Windows PC (made by scripts/share-windows.ps1) to there."
  set -a
  # shellcheck source=/dev/null
  . "$CONFIG"
  set +a
  local name
  for name in PRIMARY_HOST PRIMARY_IP REPLICATION_PASSWORD POSTGRES_PASSWORD; do
    [ -n "${!name:-}" ] || die "$CONFIG has no $name. Make it again with scripts/share-windows.ps1."
  done
}

compose() { docker compose --project-directory "$ROOT" "$@"; }

# t: the live copy (standby). f: the main database here, after a switch-over. Empty: not running.
database_role() {
  docker exec argonaut-db psql -U argonaut -d argonaut -Atc "SELECT pg_is_in_recovery()" 2>/dev/null || true
}

wait_for_database() {
  local tries=0
  until docker exec argonaut-db pg_isready -U argonaut -q 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || die "The database didn't start. See: docker compose logs argonaut-db"
    sleep 1
  done
}
