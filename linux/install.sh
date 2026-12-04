#!/usr/bin/env bash
# Sets up Argonaut on the second machine (Ubuntu). The Windows PC stays the main one; here:
# - Argonaut opens from the Windows PC, through Tailscale, with live updates (linux/argonaut.sh);
# - a live copy of the database follows the Windows PC's, ready to take over (linux/promote.sh).
#
# First, on the Windows PC: scripts\share-windows.ps1. Copy the share\ubuntu.env it writes to
# linux/ubuntu.env here, then:
#
#   ./linux/install.sh                   # set up, or check an existing setup
#   ./linux/install.sh --reset-standby   # throw this machine's copy away and make it afresh
#
# Safe to run again: an existing copy, .env and menu entry are kept.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

RESET=false
[ "${1:-}" = "--reset-standby" ] && RESET=true

load_config

# --- 1. What it needs --------------------------------------------------------------------------
step "Checking what Argonaut needs"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "  Docker with the compose plugin is missing."
  if ask "  Install it from Ubuntu's packages now (sudo apt install docker.io docker-compose-v2)?"; then
    sudo apt-get update
    sudo apt-get install -y docker.io docker-compose-v2
    sudo usermod -aG docker "$USER"
    say "Docker is installed. Log out and back in (so you're in the docker group), then run this again."
    exit 0
  fi
  die "Install Docker (https://docs.docker.com/engine/install/ubuntu/) and run this again."
fi
docker info >/dev/null 2>&1 || die "Docker isn't running, or you can't use it yet (log out and in after joining the docker group)."
say "  Docker: $(docker --version)"

if ! command -v tailscale >/dev/null; then
  say "  Tailscale is missing."
  if ask "  Install it with Tailscale's own installer (https://tailscale.com/install.sh) now?"; then
    curl -fsSL https://tailscale.com/install.sh | sh
  else
    die "Install Tailscale (https://tailscale.com/download/linux), then run this again."
  fi
fi
if ! tailscale status >/dev/null 2>&1; then
  say "  Signing in to Tailscale (use the same account as the Windows PC):"
  sudo tailscale up
fi
say "  Tailscale: connected"

# --- 2. Can it reach the Windows PC? -----------------------------------------------------------
step "Reaching the Windows PC ($PRIMARY_HOST)"
curl -fsS --max-time 10 "https://$PRIMARY_HOST/api/health" >/dev/null \
  || die "Argonaut doesn't answer at https://$PRIMARY_HOST/. Is the Windows PC on, with Argonaut running and scripts\\share-windows.ps1 done?"
say "  The app answers at https://$PRIMARY_HOST/"
docker run --rm "$POSTGRES_IMAGE" pg_isready -h "$PRIMARY_IP" -p 5433 -t 10 >/dev/null \
  || die "The Windows PC's database doesn't answer at $PRIMARY_IP:5433 (Tailscale Serve, from share-windows.ps1)."
say "  Its database answers at $PRIMARY_IP:5433"

# --- 3. Settings for this machine ----------------------------------------------------------------
step "Settings (.env)"
if [ -f "$ROOT/.env" ]; then
  say "  Keeping the existing $ROOT/.env"
else
  # Only used after a switch-over, when the app runs here: the same database password as the
  # copy it runs on, and the same assistant settings.
  umask 077
  cat > "$ROOT/.env" <<EOF
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
LLM_BASE_URL=${LLM_BASE_URL:-}
LLM_API_KEY=${LLM_API_KEY:-}
LLM_MODEL=${LLM_MODEL:-}
SETTINGS_FILE=$ROOT/.env
EOF
  say "  Wrote $ROOT/.env"
fi

# --- 4. The live copy ----------------------------------------------------------------------------
step "The live copy of the database"
if [ "$RESET" = true ]; then
  say "  This deletes this machine's copy of the database (the Windows PC's is not touched) and makes it again."
  read -r -p "  Type RESET to go ahead: " answer
  [ "$answer" = "RESET" ] || die "Nothing was changed."
  compose rm -sf argonaut-db >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
fi

compose create argonaut-db >/dev/null 2>&1 || compose create argonaut-db
if docker run --rm -v "$VOLUME:/data" "$POSTGRES_IMAGE" test -s /data/PG_VERSION; then
  say "  A copy is already here; keeping it. (--reset-standby makes it afresh.)"
else
  say "  Copying the Windows PC's database (a few seconds to a few minutes, by size)…"
  docker run --rm -e PGPASSWORD="$REPLICATION_PASSWORD" -v "$VOLUME:/var/lib/postgresql/data" "$POSTGRES_IMAGE" sh -c '
      chown postgres:postgres /var/lib/postgresql/data && chmod 700 /var/lib/postgresql/data &&
      su-exec postgres pg_basebackup -h "$0" -p 5433 -U replicator -D /var/lib/postgresql/data \
        -X stream -S ubuntu_standby -R --progress' "$PRIMARY_IP" \
    || die "The copy failed. Check REPLICATION_PASSWORD in linux/ubuntu.env, and that share-windows.ps1 ran on the Windows PC."
fi
compose up -d argonaut-db
wait_for_database
[ "$(database_role)" = "t" ] || say "  Note: this machine's database is the main one now (a switch-over happened), not a copy."
say "  The copy follows the Windows PC's database. ./linux/status.sh shows how closely."

# --- 5. Menu entry -------------------------------------------------------------------------------
step "Menu entry"
chmod +x "$ROOT"/linux/*.sh
applications="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$applications"
cat > "$applications/argonaut.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Argonaut
Comment=Your knowledge vault
Exec=$ROOT/linux/argonaut.sh
Icon=$ROOT/launcher/argonaut-256.png
Terminal=false
Categories=Office;Education;
StartupWMClass=Argonaut
EOF
update-desktop-database "$applications" >/dev/null 2>&1 || true
say "  Added Argonaut to the applications menu"

step "Done"
say "Open Argonaut from the applications menu, or run ./linux/argonaut.sh"
