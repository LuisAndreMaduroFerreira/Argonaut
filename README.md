# Argonaut

![Argonaut in dark mode: the sidebar with Notes, Works, Papers, Tests and Agent Skills, a new note open in the editor, and the Assistant panel on the right](documentation/images/argonaut.webp)

A voice-first knowledge vault for Windows, Ubuntu and macOS: notes in Markdown with `[[wikilinks]]`, books
written a page at a time, PDF papers, self-tests with scores and weekly missions, daily
tasks, and an AI assistant you can talk to. It runs on your own PC, in its own window, with
your data in a local PostgreSQL database.

- **Notes and works**: Markdown notes in groups, linked with `[[wikilinks]]`, with images,
  spell checking (English, Portuguese, French, Spanish), find and replace, and books whose
  pages join into one final view you can export.
- **Papers**: PDFs filed in folders, with their title, authors, year and DOI read from the file.
- **Tests**: import tests as JSON or have the assistant write one from your notes; scores are
  kept, and each imported batch becomes a weekly mission.
- **Missions**: daily, weekly, monthly and yearly tasks with subtasks and streaks.
- **Assistant**: ask by voice or keyboard; it can tick and change tasks for you, and reads its
  answers aloud. Speech is turned into text on your PC by whisper.cpp.
- **Agent Skills**: instructions for AI agents, kept as notes. The **Test Maker** skill tells
  any agent how to write an Argonaut test about a topic you give it.

The complete manual, covering every feature, shortcut, design decision and API route, is in
[documentation/README.md](documentation/README.md).

## How it fits together

```mermaid
flowchart LR
  exe["Argonaut.exe<br/>launcher + window (WebView2)"]
  subgraph Docker["Docker Desktop"]
    api["argonaut-api :8787<br/>Node 24 + Express<br/>serves the web app"]
    db[("argonaut-db :5433<br/>PostgreSQL 16")]
    spell["argonaut-spell<br/>hunspell"]
    whisper["argonaut-whisper<br/>whisper.cpp"]
  end
  llm["LLM proxy (cloud)<br/>optional"]
  exe -- "docker compose up -d --build" --> Docker
  exe -- "shows http://localhost:8787" --> api
  api --> db
  api --> spell
  api --> whisper
  api -. "assistant only" .-> llm
```

| Part | What it is |
|---|---|
| `src/`, `shared/` | The web app: React 18, TypeScript, Vite |
| `server/` | The API and web server: Node 24, Express, `pg`; schema changes in `server/migrations/` |
| `spell/` | The spell-check service (hunspell dictionaries) |
| `whisper/` | The speech-recognition service: whisper.cpp v1.9.5 with the multilingual `base` model |
| `launcher/` | `Argonaut.exe` (Windows, WebView2), `argonaut.py` (Linux, GTK and WebKitGTK) and `argonaut-macos.sh` (macOS, Chrome app mode or the default browser): start Docker and the containers, then show the app |
| `database/` | The schema as one SQL file, and scripts to install it on your own PostgreSQL |
| `scripts/` | The installers: `install.ps1` (Windows), `install.sh` (Ubuntu) and `install-macos.sh` (macOS) |
| `docker-compose.yml` | The four containers, bound to this PC only (127.0.0.1 and ::1) |

The ports are only reachable from the PC itself: the API has no sign-in, so it must never be
exposed to a network.

## Requirements on Windows

For Ubuntu, see [Install on Ubuntu](#install-on-ubuntu); for a Mac, [Install on macOS](#install-on-macos).

- Windows 10 or 11, 64-bit
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) with the WSL 2 backend
- The Microsoft Edge WebView2 Runtime (it comes with Windows updates)
- .NET Framework 4.8 (it ships with Windows), used to compile `Argonaut.exe`
- About 3 GB of disk for the images; the first build needs an internet connection
- Optional: an API key for an OpenAI-compatible LLM proxy, for the assistant. Everything else
  works without one.

Node.js is only needed for development: the containers build the app themselves.

## Install on Windows

```powershell
git clone <this repository> argonaut
cd argonaut
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The installer:

1. Checks for .NET Framework, the WebView2 Runtime and Docker Desktop, and offers to install
   whatever is missing with `winget`. It updates WSL and starts Docker Desktop if they're down.
2. Writes `.env` from `.env.example`. It asks for the assistant's key (Enter skips it) and,
   for a new database, sets a random `POSTGRES_PASSWORD`. An existing `.env` is kept.
3. Builds and starts the four containers with `docker compose up -d --build`. The first build
   takes several minutes, because it compiles whisper.cpp and downloads its 148 MB model,
   which is checked against its published SHA-1.
4. Waits until `http://localhost:8787/api/health` answers.
5. Builds `Argonaut.exe` with `launcher\build.ps1`. That fetches the WebView2 SDK
   (1.0.4314.35) from nuget.org once, checks that its DLLs are signed by Microsoft, and places
   them beside the exe.
6. Puts an **Argonaut** shortcut on the desktop. (Without one, the app offers **Add desktop
   icon** at the foot of its sidebar.)

Options: `-LlmApiKey <key>`, `-WithStarterTasks` (three example tasks in Missions), and
`-NoShortcut`. The script is safe to run again.

From then on, start Argonaut from the shortcut. Every launch wakes Docker if needed, runs
`docker compose up -d --build` (which rebuilds only what changed), waits for the API, and
opens the window. `Argonaut.exe --stop` stops the containers.

## Install on Ubuntu

This runs Argonaut on an Ubuntu machine on its own, with its own database. To have an Ubuntu
machine share a Windows PC's notes instead, see [A second machine (Ubuntu)](#a-second-machine-ubuntu).
Choose one or the other on a given machine: both use the same `argonaut-db-data` volume, which
the second-machine set-up turns into a read-only copy of the Windows database.

Needs Ubuntu 22.04 or newer (or another Debian-based Linux), 64-bit, about 3 GB of disk for the
images, and an internet connection for the first build. Docker Engine, its Compose plugin,
curl, and GTK 3 with WebKitGTK for Python (for the app's window; Ubuntu's desktop already has
them) are installed by the script if they're missing. No browser and no Node.js are needed.

```bash
git clone <this repository> argonaut
cd argonaut
bash scripts/install.sh
```

The installer:

1. Checks for curl, Docker Engine and the Compose plugin, and the window's GTK and WebKitGTK,
   and offers to install whatever is missing from Ubuntu's own packages (`docker.io`,
   `docker-compose-v2`, `docker-buildx`, `python3-gi`, `gir1.2-gtk-3.0`, `gir1.2-webkit2-4.1`)
   with `sudo apt-get`. It starts the Docker service and offers to add you to the `docker` group;
   if your login predates that group, it carries on under the group with `sg docker`, or with
   `sudo docker` where the system has no `sg` (Ubuntu 26.04). Log out and back in once
   afterwards, so the launcher can reach Docker on its own.
2. Writes `.env` from `.env.example`, like the Windows installer: it asks for the assistant's
   key (Enter skips it, and the key isn't echoed), sets a random `POSTGRES_PASSWORD` for a new
   database, and makes the file readable only by you. An existing `.env` is kept.
3. Builds and starts the four containers with `docker compose up -d --build`, and waits until
   `http://localhost:8787/api/health` answers.
4. Adds **Argonaut** to the app menu (`~/.local/share/applications/app.argonaut.Argonaut.desktop`) and puts
   an icon on the desktop, marked as trusted so GNOME will launch it.

Options: `--llm-api-key <key>`, `--with-starter-tasks` and `--no-shortcut`. The script is safe
to run again.

From then on, start Argonaut from the app menu or the desktop icon, which run
`launcher/argonaut.py`. Like `Argonaut.exe`, it shows a splash while it runs
`docker compose up -d --build` and waits for the API, then shows the app in a window of its
own, drawn by WebKitGTK: no browser is involved. Starting it again brings the open window to
the front, the window keeps its size between runs, links out of the app open in your
everyday browser, and exports ask where to save (starting in Downloads). Errors show on the
splash with **Try again**, and everything is logged to `~/.cache/argonaut/launcher.log`.
`launcher/argonaut.py --stop`, or **Stop Argonaut's services** in the icon's right-click
menu, stops the containers; closing the window leaves them running, as on Windows.
`ARGONAUT_DEVTOOLS=1` turns on the web inspector.

For now the Linux window has no voice input (it offers the page no microphone) and no
read-aloud (WebKitGTK has no voices), and there's no **Add desktop icon** button (that's the
Windows window's). Everything else works as on Windows.

## Install on macOS

Runs Argonaut on a Mac on its own, with its own database; to share notes with another machine,
pair them as peers ([documentation/pairing.md](documentation/pairing.md)).

Needs macOS 12 or newer, Intel or Apple silicon, about 3 GB of disk for the images, and an
internet connection for the first build. Install first:

- [Docker Desktop for Mac](https://www.docker.com/products/docker-desktop/) (pick the build for
  your chip: Apple menu › About This Mac), and open it once so it finishes setting up.
  OrbStack, or Colima with the Compose plugin, work too.
- The Command Line Developer Tools (`xcode-select --install`), for `git`. Not needed to run
  Argonaut, only to clone and update it.

No Node.js is needed.

```bash
git clone <this repository> argonaut
cd argonaut
bash scripts/install-macos.sh
```

The installer checks Docker is installed and running (it starts Docker Desktop if it's down),
writes `.env` like the Ubuntu installer (key not echoed, random `POSTGRES_PASSWORD` for a new
database, readable only by you), builds and starts the four containers, waits for the API, and
adds an **Argonaut** app to `~/Applications`, so it shows in Launchpad and Spotlight; drag it to
the Dock to keep it there. Options: `--llm-api-key <key>`, `--with-starter-tasks` and `--no-app`.
The script is safe to run again.

The Argonaut app runs `launcher/argonaut-macos.sh`: it starts Docker Desktop if needed, runs
`docker compose up -d --build`, waits for the API (progress and errors show as macOS
notifications and alerts), then opens the app. With Chrome, Edge, Brave or Chromium installed it
opens in a window of its own (app mode); otherwise in the default browser, where Safari's
**File › Add to Dock** gives it a window of its own too. Voice input and read-aloud work in
both. `launcher/argonaut-macos.sh --stop` stops the containers; closing the window leaves them
running. The launcher logs to `~/Library/Logs/Argonaut/launcher.log`.

There's no **Add desktop icon** button on a Mac (that's the Windows window's): the installer's
app takes its place.

## A second machine (Ubuntu)

> **Changing.** Argonaut is moving to machines that share notes as equal peers, each with its own
> database. Migration `0006_sync.sql` and the peer connector are already in; the install steps
> are in [documentation/installation-plan.md](documentation/installation-plan.md).
> Until those script changes land, the Tailscale set-up below is how it works.
>
> To pair two machines as peers, follow [documentation/pairing.md](documentation/pairing.md); a
> Claude Code agent on either machine does its side with the `argonaut-pairing` skill.

The Windows PC stays the main one. A second machine running Ubuntu shares its notes, privately,
through [Tailscale](https://tailscale.com):

```
 Ubuntu                                        Windows PC (main)
 ┌─────────────────────────────┐   Tailscale   ┌──────────────────────────────────┐
 │ Argonaut window ──────────── HTTPS + key ──►│ Tailscale Serve → argonaut-api   │
 │ argonaut-db: live copy ◄──── replication ───│ argonaut-db (the one you write)  │
 └─────────────────────────────┘   (private)   │ nightly backups → another disk   │
                                               └──────────────────────────────────┘
```

- **One set of notes.** Both machines use the Windows PC's Argonaut, so they can't drift apart.
- **Live updates.** A change made on either machine shows on the other within about a second,
  in the sidebar and in open tabs. Unsaved typing is never overwritten. If both edit the same
  note, the newest edit wins, and the other text is kept as a note, "Older copy: …".
- **Redundancy.** Ubuntu keeps a live, read-only copy of the database. If the Windows PC is
  lost, `linux/promote.sh` makes that copy the main one and runs Argonaut on Ubuntu.
- **Backups** go to a folder of your choosing every night. The live copy follows every change,
  a deleted note included, so the backups are what goes back in time.
- **The browser version signs in, and is text only.** The app and the database are published
  to your tailnet only, and the browser signs in with a password set on the Windows PC
  (`scripts\set-password.ps1`). It has no assistant, voice or generated tests; the Windows app
  keeps all of those. Without sharing set up, nothing from outside the Windows PC is let in.
- **Windows off?** The browser version still opens, and what you write stays on that device.
  When Windows is back, **Save all** saves it.

**On the Windows PC**

```powershell
.\scripts\share-windows.ps1     # Tailscale, keys in .env, the database, Tailscale Serve
.\scripts\install-backup-task.ps1 -Destination 'E:\Argonaut backups'   # nightly at 03:00
```

`share-windows.ps1` offers to install Tailscale and asks you to sign in once. In the Tailscale
admin console, turn on **MagicDNS** and **HTTPS certificates** (under DNS); Serve needs both.
The script writes `share\ubuntu.env`, which holds the keys the other machine needs. Copy it
there privately; git ignores it.

**On the Ubuntu machine**

```bash
git clone <this repository> argonaut && cd argonaut
cp /path/to/ubuntu.env linux/ubuntu.env
bash linux/install.sh          # Docker and Tailscale (offered), the live copy, a menu entry
```

Then open **Argonaut** from the applications menu. It opens in its own window, in Chrome,
Chromium, Edge or Brave if one is installed, and in Firefox or the default browser otherwise.

| On Ubuntu | What it does |
|---|---|
| `linux/argonaut.sh` | Opens Argonaut (what the menu entry runs) |
| `linux/status.sh` | Whether the live copy is connected, and when its last change was made |
| `linux/backup.sh [folder]` | A backup from the live copy, into `~/argonaut-backups` by default |
| `linux/promote.sh` | Switch-over: the live copy becomes the main database and the app runs here |
| `linux/install.sh --reset-standby` | Throws this machine's copy away and copies it afresh |

`scripts\share-windows.ps1 -Status` shows the same from the Windows side, and `-Stop` stops
publishing to the tailnet.

**Switching back after a switch-over.** After `promote.sh`, the Ubuntu machine holds the
newest notes. Keep Argonaut closed on the Windows PC until these steps are done: starting it
there would bring the Windows database up as the main one too, and each machine would lose the
other's changes.

1. On Ubuntu: `bash linux/backup.sh`, and copy the newest `.dump` to the Windows PC.
2. On Windows: restore it with the commands under [Everyday commands](#everyday-commands), then
   start Argonaut.
3. On Ubuntu: `bash linux/install.sh --reset-standby` makes the live copy afresh from Windows.

## The database

**With Docker, there's nothing to do.** The `argonaut-db` container creates the `argonaut`
database and user the first time, and the API brings the schema up to date every time it
starts. It applies each file in `server/migrations/` once, in order, and records it in
`schema_migrations`. The data lives in the `argonaut-db-data` Docker volume.

**From scratch, on a PostgreSQL you run yourself** (version 16 or newer):

| File | What it does |
|---|---|
| [database/create-role-and-database.sql](database/create-role-and-database.sql) | Creates the login role and its database (UTF-8, owned by that role). Run it as a superuser; it does nothing if they already exist |
| [database/schema.sql](database/schema.sql) | The whole schema: every table, index, constraint and trigger, plus the `schema_migrations` rows, so the API finds nothing left to migrate |
| [server/seeds/starter-tasks.sql](server/seeds/starter-tasks.sql) | Optional example tasks |
| [database/install-database.ps1](database/install-database.ps1) | Runs all of the above with `psql` |

```powershell
.\database\install-database.ps1 -DbHost localhost -Port 5432 -AdminUser postgres -WithStarterTasks
```

It asks for the new role's password (and psql asks for the admin's). Defaults: database and
role `argonaut`. Or do the same by hand:

```powershell
psql -h localhost -U postgres -d postgres -v ON_ERROR_STOP=1 `
     -v app_user=argonaut -v app_db=argonaut -v app_password='a long secret' `
     -f database/create-role-and-database.sql
psql -h localhost -U argonaut -d argonaut -v ON_ERROR_STOP=1 -f database/schema.sql
```

Then run the API against it, outside Docker:

```powershell
npm ci; npm run build                         # the web app, into dist\
cd server; npm ci; npm run build              # the API, into server\dist\
Copy-Item -Recurse ..\dist dist\server\public # the API serves the web app from here
$env:PGHOST='localhost'; $env:PGPORT='5432'; $env:PGDATABASE='argonaut'
$env:PGUSER='argonaut'; $env:PGPASSWORD='a long secret'
node dist\server\src\index.js                 # http://localhost:8787
```

Spell checking and speech recognition come from their containers
(`docker compose up -d argonaut-spell argonaut-whisper`, reached through `SPELL_URL` and
`WHISPER_URL`). Without them those features say they're unavailable, and the rest of the app
works.

`database/schema.sql` is generated from the migrations; don't edit it by hand. After adding a
migration, regenerate it with the database container running:

```powershell
.\database\generate-schema.ps1
```

The API tests include one (`server/test/schema-file.test.mjs`) that fails whenever
`schema.sql` and the migrations disagree.

## Configuration

`.env` in the project folder (copied from `.env.example`). It holds your key, so it is never
committed.

| Setting | Meaning |
|---|---|
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | The assistant's OpenAI-compatible endpoint, key and model. Server-side only |
| `SETTINGS_FILE` | The full path of `.env`, shown by the app's **Configure assistant** steps |
| `POSTGRES_PASSWORD` | The database password, read only when the database is first created (default `argonaut`) |
| `SHARE_HOST` | Sharing with the second machine: this PC's Tailscale name, where the browser version signs in. Set by `scripts\share-windows.ps1`; without it, nothing from outside this PC gets in. The sign-in password lives in the database, as a hash (`scripts\set-password.ps1`) |
| `REPLICATION_PASSWORD` | The password the second machine's live copy uses. Set by `scripts\share-windows.ps1` |
| `SYNC_ADDRESS` | Sync between peers: the address this machine tells its peers, like `192.168.1.10:8795`. See [documentation/installation-plan.md](documentation/installation-plan.md) |
| `SYNC_BIND` | Sync between peers: the local-network address port 8795 is published on. Unset, the connector stays on this machine |
| `SYNC_AUTO` | `1`: the launcher finds this machine's local-network address at every start and rewrites `SYNC_ADDRESS` and `SYNC_BIND` to it |
| `VITE_API_BASE_URL` | Development only: where the Vite dev server finds the API |

## Everyday commands

```powershell
.\Argonaut.exe                       # start everything and open the window
.\Argonaut.exe --stop                # stop the containers
launcher/argonaut.py [--stop]        # the same on Linux
launcher/argonaut-macos.sh [--stop]  # the same on macOS
docker compose ps                    # what's running
docker compose logs -f argonaut-api  # the API's log

# Back up the database to argonaut-backup.dump
docker exec argonaut-db pg_dump -U argonaut -Fc -f /tmp/argonaut.dump argonaut
docker cp argonaut-db:/tmp/argonaut.dump .\argonaut-backup.dump

# Restore it, replacing what's in the database
docker compose stop argonaut-api
docker cp .\argonaut-backup.dump argonaut-db:/tmp/argonaut.dump
docker exec argonaut-db pg_restore -U argonaut -d argonaut --clean --if-exists /tmp/argonaut.dump
docker compose start argonaut-api
```

Everything you write lives in the `argonaut-db-data` volume. It survives rebuilds, but not
`docker compose down -v` or a Docker Desktop reset, so keep backups somewhere else.

## Development

Needs Node.js 24.

```powershell
npm install; npm --prefix server install; npm --prefix spell install
npm run dev          # the web app with hot reload on http://localhost:5173 (API container running)
npm run check        # lint, type checks and unit tests
npm run test:api     # API tests, each on a throwaway database it creates and drops
npm run test:spell   # spell-checker tests
```

The API tests need the database container (`docker compose up -d argonaut-db`), and never
touch the real `argonaut` database.

## Privacy

- Notes, papers, tasks and tests stay in the local database.
- Speech is transcribed on your PC by `argonaut-whisper`. Recordings and their text are held in
  memory only while they're processed, and are never stored or logged.
- Only the assistant leaves the PC: your question, recent conversation and the task list go to
  the LLM endpoint in `.env`, if you configure one.
- Read-aloud uses the voices Windows offers to the window (the Linux window has none yet).

## License

No license has been chosen yet, so all rights are reserved until one is added.
