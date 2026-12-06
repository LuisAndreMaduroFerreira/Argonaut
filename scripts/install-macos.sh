#!/bin/bash
# Installs Argonaut on macOS: checks for Docker, writes .env, builds and starts the containers,
# and adds an Argonaut app to ~/Applications (it shows in Launchpad and Spotlight, and can be
# kept in the Dock).
#
# Argonaut runs as four Docker containers (database, API with the web app, spell checker,
# speech recognition). After this script, start it from the Argonaut app: it runs
# launcher/argonaut-macos.sh, which starts Docker and the containers every time and opens the app.
#
# Needs Docker Desktop for Mac (or OrbStack, or Colima with the Compose plugin). No Node.js.
#
# Safe to run again: an existing .env and database are kept, and the app is rewritten in place.
#
#   bash scripts/install-macos.sh [--llm-api-key KEY] [--with-starter-tasks] [--no-app]
#
# Written for the bash macOS ships (3.2).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
env_file="$root/.env"
launcher="$root/launcher/argonaut-macos.sh"
icon_png="$root/launcher/argonaut-256.png"
health_url='http://localhost:8787/api/health'
app="$HOME/Applications/Argonaut.app"

llm_api_key=''
with_starter_tasks=0
no_app=0
while [ $# -gt 0 ]; do
    case "$1" in
        --llm-api-key) llm_api_key="${2:?--llm-api-key needs a value}"; shift 2 ;;
        --llm-api-key=*) llm_api_key="${1#*=}"; shift ;;
        --with-starter-tasks) with_starter_tasks=1; shift ;;
        --no-app) no_app=1; shift ;;
        -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done

step() { printf '\n\033[36m== %s\033[0m\n' "$1"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$HOME/.orbstack/bin:/Applications/Docker.app/Contents/Resources/bin"
export PATH

# --- 1. What it needs ----------------------------------------------------------------------
step 'Checking what Argonaut needs'

[ "$(uname -s)" = Darwin ] || fail 'This installer is for macOS. On Ubuntu use scripts/install.sh; on Windows, scripts\install.ps1.'
case "$(uname -m)" in
    x86_64|arm64) echo "  Mac: $(sw_vers -productName) $(sw_vers -productVersion), $(uname -m)" ;;
    *) fail "Argonaut needs a 64-bit Mac, not $(uname -m)." ;;
esac

if ! command -v docker >/dev/null; then
    echo '  Docker: missing'
    if command -v brew >/dev/null; then
        echo '  Install it with:  brew install --cask docker   (then open Docker once from Applications)'
    fi
    fail 'Install Docker Desktop for Mac (https://www.docker.com/products/docker-desktop/), open it once so it finishes setting up, then run this again.'
fi
docker compose version >/dev/null 2>&1 \
    || fail "Docker is installed, but without its Compose plugin. Docker Desktop includes it; with Colima: brew install docker-compose."
echo "  Docker: $(docker --version)"
echo "  Compose: $(docker compose version --short)"

if ! docker info >/dev/null 2>&1; then
    if [ -d /Applications/Docker.app ] || [ -d "$HOME/Applications/Docker.app" ]; then
        echo '  Starting Docker Desktop'
        open -g -a Docker
    else
        fail "Docker isn't running. Start your Docker engine (Docker Desktop, OrbStack or Colima), then run this again."
    fi
    deadline=$((SECONDS + 180))
    until docker info >/dev/null 2>&1; do
        [ $SECONDS -lt $deadline ] \
            || fail "Docker didn't become ready within 3 minutes. Open Docker Desktop, accept its first-run steps if it shows any, then run this again."
        sleep 2
    done
fi
echo '  Docker engine: running'

# --- 2. Settings ---------------------------------------------------------------------------
step 'Settings (.env)'

new_database=1
docker volume ls -q --filter name=argonaut-db-data | grep -q 'argonaut-db-data$' && new_database=0

if [ -f "$env_file" ]; then
    echo "  Keeping the existing $env_file"
else
    if [ -z "$llm_api_key" ]; then
        read -r -s -p '  AI assistant key (LLM_API_KEY), or Enter to skip for now: ' llm_api_key || true
        echo
    fi
    # In a subshell, so the private umask (the file holds the key and the database password)
    # applies to .env only, not to the app made below.
    (
        umask 077
        while IFS= read -r line || [ -n "$line" ]; do
            case "$line" in
                LLM_API_KEY=*) printf 'LLM_API_KEY=%s\n' "$llm_api_key" ;;
                SETTINGS_FILE=*) printf 'SETTINGS_FILE=%s\n' "$env_file" ;;
                *) printf '%s\n' "$line" ;;
            esac
        done < "$root/.env.example" > "$env_file"
        # The database password is only read when the database is first created, so a new
        # install gets a random one; an existing database keeps the one it was made with.
        if [ "$new_database" = 1 ]; then
            password="$(head -c 24 /dev/urandom | base64 | tr -d '+/=\n')"
            printf '\n# The database password, set when the database was first created. Keep it with the backups.\nPOSTGRES_PASSWORD=%s\n' "$password" >> "$env_file"
        fi
    )
    echo "  Wrote $env_file"
fi

# --- 3. Containers -------------------------------------------------------------------------
step 'Building and starting the containers (the first time takes several minutes: it compiles speech recognition and downloads its 148 MB model)'

docker compose --project-directory "$root" up -d --build \
    || fail "docker compose couldn't start the containers; see the messages above."

echo '  Waiting for Argonaut to answer'
deadline=$((SECONDS + 180))
until curl -fsS --max-time 5 "$health_url" 2>/dev/null | grep -q '"ok":true'; do
    [ $SECONDS -lt $deadline ] || fail "The API didn't answer on http://localhost:8787. Check: docker compose logs argonaut-api"
    sleep 2
done
echo '  Argonaut answers on http://localhost:8787'

if [ "$with_starter_tasks" = 1 ]; then
    docker exec -i argonaut-db psql -U argonaut -d argonaut -v ON_ERROR_STOP=1 -q \
        < "$root/server/seeds/starter-tasks.sql" || fail 'Adding the starter tasks failed.'
    echo '  Added the starter tasks'
fi

# --- 4. The Argonaut app -------------------------------------------------------------------
if [ "$no_app" = 0 ]; then
    step 'Adding the Argonaut app to ~/Applications'

    chmod +x "$launcher"
    # Only ever replace an app this script made (not, say, a Safari web app of the same name).
    if [ -e "$app" ]; then
        existing_id="$(defaults read "$app/Contents/Info" CFBundleIdentifier 2>/dev/null || true)"
        [ "$existing_id" = 'app.argonaut.Argonaut.launcher' ] \
            || fail "$app exists and wasn't made by this script; move it away, or run this with --no-app."
        rm -rf "$app"
    fi
    mkdir -p "$(dirname "$app")"

    # The app is a thin wrapper: it runs the launcher in this folder, so a git pull updates it.
    # It's an AppleScript applet, not a shell script in a bundle: macOS won't let a script app
    # ask for access to a protected folder like ~/Documents (it denies it without asking), while
    # an applet gets the usual "would like to access files in your Documents folder" prompt.
    # The launcher runs in the background, so the applet quits at once and the launcher reports
    # through notifications.
    launcher_as="${launcher//\\/\\\\}"
    launcher_as="${launcher_as//\"/\\\"}"
    osacompile -o "$app" -e "do shell script \"ARGONAUT_FROM_APP=1 /bin/bash \" & quoted form of \"$launcher_as\" & \" > /dev/null 2>&1 &\"" \
        || fail "Making the Argonaut app failed (osacompile)."

    plist="$app/Contents/Info.plist"
    access='Argonaut starts its services from the Argonaut project folder, and needs to read it.'
    /usr/libexec/PlistBuddy \
        -c 'Add :CFBundleIdentifier string app.argonaut.Argonaut.launcher' \
        -c 'Add :CFBundleShortVersionString string 0.1.0' "$plist" >/dev/null
    for key in NSDocumentsFolderUsageDescription NSDesktopFolderUsageDescription NSDownloadsFolderUsageDescription; do
        /usr/libexec/PlistBuddy -c "Delete :$key" "$plist" >/dev/null 2>&1 || true
        /usr/libexec/PlistBuddy -c "Add :$key string $access" "$plist" >/dev/null
    done
    # Our icon in place of the applet's: drop the asset catalog's icon so applet.icns is used.
    /usr/libexec/PlistBuddy -c 'Delete :CFBundleIconName' "$plist" >/dev/null 2>&1 || true
    rm -f "$app/Contents/Resources/Assets.car"

    # The icon, from the 256 px PNG, with the tools macOS ships.
    iconset="$(mktemp -d)/argonaut.iconset"
    mkdir -p "$iconset"
    for size in 16 32 128 256; do
        sips -z "$size" "$size" "$icon_png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
        double=$((size * 2))
        if [ "$double" -le 256 ]; then
            sips -z "$double" "$double" "$icon_png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
        fi
    done
    iconutil -c icns "$iconset" -o "$app/Contents/Resources/applet.icns" \
        || echo '  (The icon could not be made; the app keeps the applet icon.)'
    rm -rf "$(dirname "$iconset")"

    # Signed for this Mac only (ad hoc): recent macOS won't open an app whose signature doesn't
    # match its contents, and the edits above changed them.
    codesign --force --deep --sign - "$app" >/dev/null 2>&1 \
        || fail "Signing the Argonaut app failed (codesign --sign -)."
    touch "$app"  # Finder picks up the new icon

    echo "  App: $app"
    echo '  The first time it opens, macOS asks to let Argonaut access the folder this project is'
    echo '  in (Documents, for example): click Allow. Reinstalling the app asks again.'
fi

step 'Done'
if [ "$no_app" = 0 ]; then
    echo 'Start Argonaut from the Argonaut app (Launchpad, Spotlight, or ~/Applications; drag it to the Dock to keep it there).'
fi
echo "Or run: $launcher"
echo 'It starts Docker and the containers itself each time, and opens the app when they answer.'
echo "Stop the containers with: $launcher --stop"
