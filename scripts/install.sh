#!/usr/bin/env bash
# Installs Argonaut on Ubuntu (or another Debian-based Linux): checks what it needs, writes .env,
# builds and starts the containers, and adds Argonaut to the app menu and the desktop.
#
# Argonaut runs as four Docker containers (database, API with the web app, spell checker,
# speech recognition) and opens in a window of its own (GTK and WebKitGTK, no browser) from
# launcher/argonaut.py. After this script, start it from the app menu or the desktop icon: the
# launcher starts the containers every time.
#
# Safe to run again: an existing .env, database and desktop entry are kept (the entry is
# rewritten in place).
#
#   bash scripts/install.sh [--llm-api-key KEY] [--with-starter-tasks] [--no-shortcut]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$root/.env"
launcher="$root/launcher/argonaut.py"
icon="$root/launcher/argonaut-256.png"
health_url='http://localhost:8787/api/health'

llm_api_key=''
with_starter_tasks=0
no_shortcut=0
original_args=("$@")
while [ $# -gt 0 ]; do
    case "$1" in
        --llm-api-key) llm_api_key="${2:?--llm-api-key needs a value}"; shift 2 ;;
        --llm-api-key=*) llm_api_key="${1#*=}"; shift ;;
        --with-starter-tasks) with_starter_tasks=1; shift ;;
        --no-shortcut) no_shortcut=1; shift ;;
        -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done

step() { printf '\n\033[36m== %s\033[0m\n' "$1"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }
ask() { local reply; read -r -p "$1 [y/N] " reply; [[ "$reply" =~ ^([yY]|[yY][eE][sS]|[sS]|[sS][iI][mM])$ ]]; }

# --- 1. What it needs ----------------------------------------------------------------------
step 'Checking what Argonaut needs'

[ "$(uname -s)" = Linux ] || fail 'This installer is for Linux. On Windows, use scripts\install.ps1.'
# A second machine (linux/install.sh) keeps a copy of the Windows PC's database in the same
# volume; this installer would start a separate database on top of it.
[ ! -f "$root/linux/ubuntu.env" ] \
    || fail 'This machine is set up as a second machine (linux/ubuntu.env exists): use linux/install.sh and linux/argonaut.sh instead. See "A second machine (Ubuntu)" in the README.'
case "$(uname -m)" in
    x86_64|aarch64) echo "  Architecture: $(uname -m)" ;;
    *) fail "Argonaut needs a 64-bit PC (x86_64 or aarch64), not $(uname -m)." ;;
esac

if ! command -v curl >/dev/null; then
    command -v apt-get >/dev/null && ask '  curl is missing. Install it with apt now?' \
        && sudo apt-get install -y curl || fail 'Install curl, then run this again.'
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
    echo '  Docker Engine with the Compose plugin: missing'
    if command -v apt-get >/dev/null && ask '  Install Docker from Ubuntu (docker.io, docker-compose-v2, docker-buildx) now?'; then
        sudo apt-get update
        sudo apt-get install -y docker.io docker-compose-v2 docker-buildx
    else
        fail 'Install Docker Engine and its Compose plugin (https://docs.docker.com/engine/install/ubuntu/), then run this again.'
    fi
fi
echo "  Docker: $(docker --version)"
echo "  Compose: $(docker compose version --short)"

# The window: GTK 3 and WebKitGTK through Python (Ubuntu's desktop has them already).
window_packages='python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1'
window_check="import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1'); from gi.repository import Gtk, WebKit2"
if ! python3 -c "$window_check" >/dev/null 2>&1; then
    echo '  GTK and WebKitGTK for Python (the app window): missing'
    if command -v apt-get >/dev/null && ask "  Install them ($window_packages) now?"; then
        # shellcheck disable=SC2086
        sudo apt-get install -y $window_packages
        python3 -c "$window_check" >/dev/null 2>&1 || fail 'GTK and WebKitGTK still fail to load in Python; see the messages above.'
    else
        fail "Argonaut's window needs: sudo apt-get install $window_packages"
    fi
fi
echo '  App window: GTK 3 and WebKitGTK found'

# The engine is a system service; the socket starts it on demand, but make it start at boot too.
if command -v systemctl >/dev/null && ! systemctl is-active --quiet docker; then
    echo '  Starting the Docker service'
    sudo systemctl enable --now docker
fi

# Using Docker without sudo needs membership of the docker group, which a login only picks up
# when it starts. Until the next login, this run uses the group through sg where the system has
# it, and otherwise runs Docker with sudo.
docker=(docker)
relogin=0
if ! docker info >/dev/null 2>&1; then
    if ! id -nG "$USER" | tr ' ' '\n' | grep -qx docker; then
        ask "  Docker needs '$USER' in the docker group (this gives root-level access to Docker). Add it now?" \
            || fail "Docker isn't usable by '$USER'. Add it to the docker group (sudo usermod -aG docker $USER), log in again, and run this again."
        sudo usermod -aG docker "$USER"
    fi
    relogin=1
    if command -v sg >/dev/null && [ -z "${ARGONAUT_SG:-}" ]; then
        echo '  Your login predates your docker group membership: continuing under the group'
        exec env ARGONAUT_SG=1 sg docker -c "$(printf '%q ' bash "$0" "${original_args[@]}")"
    fi
    echo '  Your login predates your docker group membership: using sudo for Docker this time'
    sudo docker info >/dev/null \
        || fail "sudo docker didn't work (a wrong or missing password, or Docker isn't running: sudo systemctl start docker). Run this again."
    docker=(sudo docker)
fi
echo '  Docker engine: running'

# --- 2. Settings ---------------------------------------------------------------------------
step 'Settings (.env)'

new_database=1
"${docker[@]}" volume ls -q --filter name=argonaut-db-data | grep -q 'argonaut-db-data$' && new_database=0

if [ -f "$env_file" ]; then
    echo "  Keeping the existing $env_file"
else
    if [ -z "$llm_api_key" ]; then
        read -r -s -p '  AI assistant key (LLM_API_KEY), or Enter to skip for now: ' llm_api_key
        echo
    fi
    umask 077  # the file holds the key and the database password
    while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
            LLM_API_KEY=*) printf 'LLM_API_KEY=%s\n' "$llm_api_key" ;;
            SETTINGS_FILE=*) printf 'SETTINGS_FILE=%s\n' "$env_file" ;;
            *) printf '%s\n' "$line" ;;
        esac
    done < "$root/.env.example" > "$env_file"
    # The database password is only read when the database is first created, so a new install
    # gets a random one; an existing database keeps the one it was made with.
    if [ "$new_database" = 1 ]; then
        password="$(head -c 24 /dev/urandom | base64 | tr -d '+/=\n')"
        printf '\n# The database password, set when the database was first created. Keep it with the backups.\nPOSTGRES_PASSWORD=%s\n' "$password" >> "$env_file"
    fi
    echo "  Wrote $env_file"
fi

# --- 3. Containers -------------------------------------------------------------------------
step 'Building and starting the containers (the first time takes several minutes: it compiles speech recognition and downloads its 148 MB model)'

"${docker[@]}" compose --project-directory "$root" up -d --build \
    || fail "docker compose couldn't start the containers; see the messages above."

echo '  Waiting for Argonaut to answer'
deadline=$((SECONDS + 180))
until curl -fsS --max-time 5 "$health_url" 2>/dev/null | grep -q '"ok":true'; do
    [ $SECONDS -lt $deadline ] || fail "The API didn't answer on http://localhost:8787. Check: docker compose logs argonaut-api"
    sleep 2
done
echo '  Argonaut answers on http://localhost:8787'

if [ "$with_starter_tasks" = 1 ]; then
    "${docker[@]}" exec -i argonaut-db psql -U argonaut -d argonaut -v ON_ERROR_STOP=1 -q \
        < "$root/server/seeds/starter-tasks.sql" || fail 'Adding the starter tasks failed.'
    echo '  Added the starter tasks'
fi

# --- 4. App menu and desktop ---------------------------------------------------------------
step 'Adding Argonaut to the app menu'

chmod +x "$launcher"
apps_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$apps_dir"
# Named after the window's application id, so the dock shows Argonaut's icon for it.
entry="$apps_dir/app.argonaut.Argonaut.desktop"
# Exec quoting per the desktop entry spec: the path goes in double quotes.
cat > "$entry" <<EOF
[Desktop Entry]
Type=Application
Name=Argonaut
Comment=Voice-first knowledge vault
Exec="$launcher"
Icon=$icon
Terminal=false
StartupWMClass=app.argonaut.Argonaut
Categories=Office;Education;
StartupNotify=true
Actions=Stop;

[Desktop Action Stop]
Name=Stop Argonaut's services
Exec="$launcher" --stop
EOF
chmod +x "$entry"
command -v update-desktop-database >/dev/null && update-desktop-database "$apps_dir" >/dev/null 2>&1 || true
echo "  App menu entry: $entry"

if [ "$no_shortcut" = 0 ]; then
    desktop_dir="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
    if [ -d "$desktop_dir" ] && [ "$desktop_dir" != "$HOME" ]; then
        icon_file="$desktop_dir/Argonaut.desktop"
        cp "$entry" "$icon_file"
        chmod +x "$icon_file"
        # GNOME only launches desktop icons it has been told to trust.
        command -v gio >/dev/null && gio set "$icon_file" metadata::trusted true 2>/dev/null || true
        echo "  Desktop icon: $icon_file"
    fi
fi

step 'Done'
echo "Start Argonaut from the app menu or the desktop icon, or run $launcher."
echo 'It starts the containers itself each time, and opens its window when they answer.'
echo "Stop the containers with: $launcher --stop"
if [ "$relogin" = 1 ]; then
    printf '\n\033[33mLog out and back in once before using the launcher, so it can reach Docker without sudo.\033[0m\n'
fi
