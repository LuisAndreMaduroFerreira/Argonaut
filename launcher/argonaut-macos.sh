#!/bin/bash
# Argonaut for macOS: the counterpart of Argonaut.exe and launcher/argonaut.py.
#
# Starts Docker Desktop if it's down, starts every service in docker-compose.yml, waits for the
# API to answer, and opens the app: in a window of its own (app mode) when Chrome, Edge, Brave or
# Chromium is installed, and in the default browser (Safari) otherwise.
#
#   launcher/argonaut-macos.sh          start everything and open the app
#   launcher/argonaut-macos.sh --stop   stop the containers
#
# Closing the window leaves the containers running, as on Windows and Linux; the next start is
# then quick. The Argonaut app in ~/Applications (made by scripts/install-macos.sh) runs this.
#
# ARGONAUT_HOME picks the project folder (default: the folder above this script). Progress and
# errors are logged to ~/Library/Logs/Argonaut/launcher.log.
#
# Written for the bash macOS ships (3.2).
set -uo pipefail

APP_URL='http://localhost:8787'
HEALTH_URL="$APP_URL/api/health"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="${ARGONAUT_HOME:-$(dirname "$here")}"
log_dir="$HOME/Library/Logs/Argonaut"
log_file="$log_dir/launcher.log"

# An app started from Finder or the Dock gets a bare PATH; add where Docker Desktop, Homebrew
# and OrbStack put the docker command.
PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$HOME/.orbstack/bin:/Applications/Docker.app/Contents/Resources/bin"
export PATH

mkdir -p "$log_dir"
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$log_file"; }

# From the Argonaut app (which sets ARGONAUT_FROM_APP), messages go to macOS notifications and
# alerts; from anywhere else, to the terminal.
interactive=1
[ "${ARGONAUT_FROM_APP:-}" = 1 ] && interactive=0

osa_quote() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }

say_status() {
    log "$1"
    if [ "$interactive" = 1 ]; then
        printf '%s\n' "$1"
    else
        osascript -e "display notification $(osa_quote "$1") with title \"Argonaut\"" >/dev/null 2>&1 || true
    fi
}

fail() {
    log "ERROR: $1 ${2:-}"
    if [ "$interactive" = 1 ]; then
        printf '\033[31m%s\033[0m\n' "$1" >&2
        [ -n "${2:-}" ] && printf '%s\n' "$2" >&2
    else
        osascript -e "display alert \"Argonaut couldn't start\" message $(osa_quote "$1${2:+

$2}

Log: $log_file") as critical" >/dev/null 2>&1 || true
    fi
    exit 1
}

[ -f "$root/docker-compose.yml" ] \
    || fail "There's no docker-compose.yml in $root." 'Set ARGONAUT_HOME to the Argonaut folder.'
cd "$root" || fail "Can't open $root."

command -v docker >/dev/null \
    || fail "Argonaut runs its database and API in Docker, which isn't installed." \
            'Install Docker Desktop, then run: bash scripts/install-macos.sh'

# Docker Desktop (or OrbStack, or Colima) must be running. Docker Desktop is started here if
# it's installed; the others are left to the person.
ensure_docker() {
    docker info >/dev/null 2>&1 && return 0
    if [ -d /Applications/Docker.app ] || [ -d "$HOME/Applications/Docker.app" ]; then
        say_status 'Starting Docker Desktop…'
        open -g -a Docker || fail "Docker Desktop didn't start."
    elif [ -d /Applications/OrbStack.app ]; then
        say_status 'Starting OrbStack…'
        open -g -a OrbStack || fail "OrbStack didn't start."
    else
        fail "Docker isn't running." 'Start Docker Desktop (or your Docker engine), then try again.'
    fi
    local deadline=$((SECONDS + 180))
    until docker info >/dev/null 2>&1; do
        [ $SECONDS -lt $deadline ] \
            || fail "Docker didn't become ready within 3 minutes." 'Open Docker Desktop and check it has finished starting.'
        sleep 2
    done
    log 'Docker is running'
}

if [ "${1:-}" = '--stop' ]; then
    if ! docker info >/dev/null 2>&1; then
        say_status "Docker isn't running, so Argonaut's services are already stopped."
        exit 0
    fi
    say_status "Stopping Argonaut's services…"
    docker compose stop >> "$log_file" 2>&1 || fail "Docker couldn't stop Argonaut's services."
    say_status "Argonaut's services are stopped."
    exit 0
fi

healthy() { curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null | grep -q '"ok":true'; }

# --- The sync connector's address --------------------------------------------------------------

# The address this Mac would send internet traffic from (the interface of its route to 1.1.1.1;
# nothing is sent), kept only when it's a private local-network one: not a VPN's, not link-local.
local_network_address() {
    local interface address a b
    interface="$(route -n get 1.1.1.1 2>/dev/null | awk '/interface:/{print $2; exit}')"
    [ -n "$interface" ] || return 1
    address="$(ipconfig getifaddr "$interface" 2>/dev/null)" || return 1
    IFS=. read -r a b _ _ <<< "$address"
    case "$a" in ''|*[!0-9]*) return 1 ;; esac
    case "$b" in ''|*[!0-9]*) return 1 ;; esac
    if [ "$a" = 10 ] || { [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } \
        || { [ "$a" = 192 ] && [ "$b" = 168 ]; }; then
        printf '%s' "$address"
    else
        return 1
    fi
}

# A setting's value in .env: its last line, without surrounding spaces and quotes.
env_value() {
    grep -E "^$1=" "$root/.env" 2>/dev/null | tail -n 1 | sed -E "s/^$1=//; s/^[[:space:]]+//; s/[[:space:]]+\$//; s/^\"+//; s/\"+\$//"
}

# With SYNC_AUTO=1 in .env, writes this Mac's current local-network address to SYNC_ADDRESS and
# SYNC_BIND before the services start, so the sync connector follows the Mac when the router hands
# it a new address (documentation/pairing.md). Peers learn it the next time this Mac connects to
# them. Without a local network the connector stays on this Mac (127.0.0.1), so the app still
# starts. The same as launcher/argonaut.py and Argonaut.exe do.
refresh_sync_address() {
    local env_file="$root/.env" auto current port lan bind address shown kept
    [ -f "$env_file" ] || return 0
    auto="$(env_value SYNC_AUTO | tr '[:upper:]' '[:lower:]')"
    [ "$auto" = 1 ] || [ "$auto" = true ] || return 0
    current="$(env_value SYNC_ADDRESS)"
    port=8795
    case "$current" in *:?*) port="${current##*:}" ;; esac
    if lan="$(local_network_address)"; then
        bind="$lan"
        address="$lan:$port"
        shown="$address"
    else
        bind=127.0.0.1
        address=''
        shown='this machine only (no local network)'
    fi
    if [ "$(env_value SYNC_BIND)" = "$bind" ] && [ "$current" = "$address" ]; then
        return 0
    fi
    # Rewritten in place (not replaced), so .env keeps its owner-only permissions.
    kept="$(grep -vE '^SYNC_(ADDRESS|BIND)=' "$env_file")"
    printf '%s\nSYNC_ADDRESS=%s\nSYNC_BIND=%s\n' "$kept" "$address" "$bind" > "$env_file" \
        || { log "Couldn't write the sync address to $env_file"; return 0; }
    log "sync address: $shown"
    [ "$interactive" = 1 ] && printf 'Sync address: %s\n' "$shown"
    return 0
}

ensure_docker
refresh_sync_address

say_status "Starting Argonaut's services… (the first start builds them, which takes several minutes)"
log 'docker compose up -d --build'
if [ "$interactive" = 1 ]; then
    docker compose up -d --build 2>&1 | tee -a "$log_file"
    status=${PIPESTATUS[0]}
else
    docker compose up -d --build >> "$log_file" 2>&1
    status=$?
fi
if [ "$status" != 0 ]; then
    # A build that fails (a type error, a failing test) keeps the version that was running.
    if healthy; then
        log 'The build failed; opening the version that is still running'
    else
        fail "docker compose couldn't start Argonaut's services." 'See the log for the details.'
    fi
fi

deadline=$((SECONDS + 180))
until healthy; do
    if [ $SECONDS -ge $deadline ]; then
        docker compose logs --tail 60 argonaut-api >> "$log_file" 2>&1
        fail "The API didn't answer on $APP_URL." 'Its last lines are in the log.'
    fi
    sleep 2
done
log "The API answers on $APP_URL"

# A window of its own where a Chromium browser offers app mode; the default browser otherwise.
for browser in 'Google Chrome' 'Microsoft Edge' 'Brave Browser' 'Chromium'; do
    if [ -d "/Applications/$browser.app" ] || [ -d "$HOME/Applications/$browser.app" ]; then
        log "Opening in $browser (app mode)"
        open -na "$browser" --args --app="$APP_URL" --new-window && exit 0
    fi
done
log 'Opening in the default browser'
open "$APP_URL"
