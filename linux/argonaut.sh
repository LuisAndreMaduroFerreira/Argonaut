#!/usr/bin/env bash
# Opens Argonaut on the second machine, in a window of its own.
# Normally that's the Windows PC's Argonaut, through Tailscale, and this machine's live copy of
# the database is kept running. After a switch-over (linux/promote.sh) the whole app runs here.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
load_config

compose up -d argonaut-db >/dev/null 2>&1 || true
if [ "$(database_role)" = "f" ]; then
  # This machine is the main one now.
  compose up -d --build >/dev/null
  url="http://localhost:8787/"
else
  # The browser version: sign in once; the session lasts while it's used (30 days idle at most).
  url="https://$PRIMARY_HOST/"
fi

profile="${XDG_DATA_HOME:-$HOME/.local/share}/argonaut/browser"
for browser in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge brave-browser; do
  path="$(command -v "$browser" 2>/dev/null)" || continue
  # Snap browsers can't write to hidden folders in the home directory.
  case "$path" in /snap/*) profile="$HOME/snap/${browser%%-*}/common/argonaut-profile" ;; esac
  mkdir -p "$profile"
  exec "$path" --app="$url" --user-data-dir="$profile" --class=Argonaut --no-first-run \
    --no-default-browser-check >/dev/null 2>&1
done
if command -v firefox >/dev/null; then exec firefox --new-window "$url"; fi
exec xdg-open "$url"
