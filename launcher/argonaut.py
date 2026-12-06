#!/usr/bin/env python3
"""Argonaut for Linux: the counterpart of Argonaut.exe.

Starts every service in docker-compose.yml, waits for the API to answer, and shows the app in
a window of its own, drawn by WebKitGTK (GTK 3, WebKit2 4.1), so no browser is needed.

    launcher/argonaut.py          start everything and open the window
    launcher/argonaut.py --stop   stop the containers

Closing the window leaves the containers running, as on Windows; the next start is then quick.

For now the window has no microphone (voice input) and no read-aloud: the page is told the
microphone doesn't exist, and WebKitGTK offers it no voices.

ARGONAUT_HOME picks the project folder (default: the folder above this script), and
ARGONAUT_DEVTOOLS=1 turns on the web inspector (right-click, Inspect Element).
"""

import grp
import ipaddress
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

APP_ID = "app.argonaut.Argonaut"
APP_URL = "http://localhost:8787"
HEALTH_URL = APP_URL + "/api/health"
APP_HOSTS = {"localhost:8787", "127.0.0.1:8787", "[::1]:8787"}

HERE = os.path.dirname(os.path.realpath(__file__))
ROOT = os.environ.get("ARGONAUT_HOME") or os.path.dirname(HERE)
ICON = os.path.join(HERE, "argonaut-256.png")


def xdg(variable, fallback):
    return os.path.join(os.environ.get(variable) or os.path.expanduser(fallback), "argonaut")


DATA_DIR = xdg("XDG_DATA_HOME", "~/.local/share")
CACHE_DIR = xdg("XDG_CACHE_HOME", "~/.cache")
CONFIG_DIR = xdg("XDG_CONFIG_HOME", "~/.config")
LOG_FILE = os.path.join(CACHE_DIR, "launcher.log")
BOUNDS_FILE = os.path.join(CONFIG_DIR, "window.json")


def log(text):
    os.makedirs(CACHE_DIR, exist_ok=True)
    with open(LOG_FILE, "a", encoding="utf-8") as file:
        file.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text.rstrip("\n") + "\n")


class LaunchError(Exception):
    def __init__(self, message, detail=""):
        super().__init__(message)
        self.message = message
        self.detail = detail


# --- Docker ---------------------------------------------------------------------------------


def find_docker():
    docker = shutil.which("docker")
    if not docker:
        raise LaunchError(
            "Argonaut runs its database and API in Docker, which isn't installed.",
            "Install it with: bash scripts/install.sh",
        )
    if not os.path.isfile(os.path.join(ROOT, "docker-compose.yml")):
        raise LaunchError(
            f"There's no docker-compose.yml in {ROOT}.",
            "Set ARGONAUT_HOME to the Argonaut folder.",
        )
    return docker


def engine_ready(docker):
    try:
        return subprocess.run(
            [docker, "version", "--format", "{{.Server.Version}}"],
            capture_output=True, timeout=20,
        ).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def ensure_engine(docker):
    if engine_ready(docker):
        return
    user = os.environ.get("USER") or os.getlogin()
    try:
        group = grp.getgrnam("docker")
    except KeyError:
        group = None
    if group and user in group.gr_mem and group.gr_gid not in os.getgroups():
        raise LaunchError(
            "You were added to the docker group after this login started.",
            "Log out and back in once, then start Argonaut again.",
        )
    if group and user not in group.gr_mem:
        raise LaunchError(
            f"Docker doesn't let '{user}' in.",
            f"Run: sudo usermod -aG docker {user}\nthen log out and back in, and start Argonaut again.",
        )
    raise LaunchError("Docker isn't running.", "Run: sudo systemctl start docker\nthen start Argonaut again.")


def run_docker(docker, arguments, failure, on_line=None, timeout=20 * 60):
    """Runs docker in the project folder, logging its output and passing each line on."""
    log("docker " + " ".join(arguments))
    output = []
    process = subprocess.Popen(
        [docker, *arguments], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, errors="replace",
    )
    deadline = time.monotonic() + timeout
    for line in process.stdout:
        line = line.rstrip()
        output.append(line)
        log(line)
        if on_line and line:
            on_line(line)
        if time.monotonic() > deadline:
            process.kill()
            output.append("(timed out)")
            break
    process.wait()
    if process.returncode != 0:
        raise LaunchError(failure, "docker " + " ".join(arguments) + "\n\n" + "\n".join(output[-60:]))


# --- The sync connector's address ---------------------------------------------------------------


def local_network_address():
    """The address this machine would send internet traffic from (a UDP "connect" sends nothing),
    kept only when it's a private local-network one: not a VPN's, not link-local."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("1.1.1.1", 53))
            address = ipaddress.ip_address(probe.getsockname()[0])
    except OSError:
        return None
    private = any(address in ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
    return str(address) if private else None


def refresh_sync_address():
    """With SYNC_AUTO=1 in .env, writes this machine's current local-network address to
    SYNC_ADDRESS and SYNC_BIND before the services start, so the sync connector follows the
    machine when the router hands it a new address (documentation/pairing.md). Peers learn it
    the next time this machine connects to them. Without a local network the connector stays on
    this machine (127.0.0.1), so the app still starts. Answers what was written, or None."""
    env_file = os.path.join(ROOT, ".env")
    try:
        with open(env_file, encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except OSError:
        return None

    def value(key):
        found = None
        for line in lines:
            if line.startswith(key + "="):
                found = line[len(key) + 1:].strip().strip('"')
        return found

    if (value("SYNC_AUTO") or "").lower() not in ("1", "true"):
        return None
    current = value("SYNC_ADDRESS") or ""
    port = current.rsplit(":", 1)[1] if ":" in current and not current.endswith(":") else "8795"
    lan = local_network_address()
    bind = lan or "127.0.0.1"
    address = f"{lan}:{port}" if lan else ""
    shown = address or "this machine only (no local network)"
    if value("SYNC_BIND") == bind and current == address:
        return shown
    lines = [line for line in lines if not line.startswith(("SYNC_ADDRESS=", "SYNC_BIND="))]
    lines += [f"SYNC_ADDRESS={address}", f"SYNC_BIND={bind}"]
    with open(env_file, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    log(f"sync address: {shown}")
    return shown


def healthy():
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=5) as response:
            return json.load(response).get("ok") is True
    except (OSError, ValueError, urllib.error.URLError):
        return False


def wait_for_health(docker, timeout=180):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if healthy():
            return
        time.sleep(1)
    logs = subprocess.run(
        [docker, "compose", "logs", "--tail", "60", "argonaut-api"],
        cwd=ROOT, capture_output=True, text=True, errors="replace",
    )
    raise LaunchError(
        f"Argonaut's API didn't answer on {APP_URL} within 3 minutes.",
        (logs.stdout + logs.stderr).strip(),
    )


def stop():
    """--stop: stops the containers, from a terminal, without a window."""
    try:
        docker = find_docker()
        if engine_ready(docker):
            print("Stopping Argonaut's services…")
            run_docker(docker, ["compose", "stop"], "Docker couldn't stop Argonaut's services.",
                       on_line=print)
        print("Argonaut's services are stopped.")
        return 0
    except LaunchError as error:
        print(error.message, file=sys.stderr)
        if error.detail:
            print(error.detail, file=sys.stderr)
        return 1


# --- The window -----------------------------------------------------------------------------


def is_app(uri):
    if uri.startswith("blob:"):
        uri = uri[len("blob:"):]
    parts = urllib.parse.urlsplit(uri)
    return parts.scheme in ("http", "https") and parts.netloc in APP_HOSTS


SPLASH_CSS = b"""
.argonaut-splash { background-color: #15181b; }
.argonaut-splash label { color: #e6e9ec; }
.argonaut-title { font-size: 22pt; font-weight: 600; }
.argonaut-status { font-size: 12pt; }
.argonaut-detail { color: #8b949e; font-family: monospace; font-size: 9pt; }
.argonaut-error textview, .argonaut-error textview text {
    background-color: #1c2024; color: #c9d1d9; font-family: monospace; font-size: 9pt;
}
"""


def main_window():
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("WebKit2", "4.1")
    gi.require_version("Pango", "1.0")
    from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, Pango, WebKit2

    GLib.set_prgname(APP_ID)
    GLib.set_application_name("Argonaut")

    def open_outside(uri):
        log("open outside: " + uri)
        try:
            Gio.AppInfo.launch_default_for_uri(uri, None)
        except GLib.Error as error:
            log("couldn't open it: " + error.message)

    class Argonaut(Gtk.Application):
        def __init__(self):
            super().__init__(application_id=APP_ID)
            self.window = None
            self.stack = None
            self.view = None
            self.context = None

        # A second launch lands here in the first one, which comes to the front.
        def do_activate(self):
            if self.window:
                self.window.present()
                return
            provider = Gtk.CssProvider()
            provider.load_from_data(SPLASH_CSS)
            Gtk.StyleContext.add_provider_for_screen(
                Gdk.Screen.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

            self.window = Gtk.ApplicationWindow(application=self, title="Argonaut")
            if os.path.isfile(ICON):
                self.window.set_icon_from_file(ICON)
            self.window.set_size_request(480, 400)
            self.place_window()
            self.window.connect("delete-event", self.save_bounds)

            self.stack = Gtk.Stack(transition_type=Gtk.StackTransitionType.CROSSFADE)
            self.stack.add_named(self.build_splash(), "splash")
            self.window.add(self.stack)
            self.window.show_all()
            self.start()

        # --- Splash and errors

        def build_splash(self):
            box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
            box.get_style_context().add_class("argonaut-splash")
            inner = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                            halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER, vexpand=True)
            inner.set_size_request(460, -1)
            if os.path.isfile(ICON):
                inner.pack_start(Gtk.Image.new_from_pixbuf(
                    GdkPixbuf.Pixbuf.new_from_file_at_size(ICON, 96, 96)), False, False, 0)
            title = Gtk.Label(label="Argonaut")
            title.get_style_context().add_class("argonaut-title")
            inner.pack_start(title, False, False, 0)
            self.spinner = Gtk.Spinner(active=True)
            inner.pack_start(self.spinner, False, False, 6)
            self.status = Gtk.Label(label="Starting…", wrap=True, justify=Gtk.Justification.CENTER)
            self.status.get_style_context().add_class("argonaut-status")
            inner.pack_start(self.status, False, False, 0)
            self.detail = Gtk.Label(label="", ellipsize=Pango.EllipsizeMode.END, max_width_chars=60)
            self.detail.get_style_context().add_class("argonaut-detail")
            inner.pack_start(self.detail, False, False, 0)

            self.error_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, no_show_all=True)
            self.error_box.get_style_context().add_class("argonaut-error")
            scroller = Gtk.ScrolledWindow(min_content_height=180, min_content_width=560)
            self.error_text = Gtk.TextView(editable=False, cursor_visible=False,
                                           wrap_mode=Gtk.WrapMode.WORD_CHAR, left_margin=8,
                                           right_margin=8, top_margin=6, bottom_margin=6)
            scroller.add(self.error_text)
            self.error_box.pack_start(scroller, True, True, 0)
            buttons = Gtk.Box(spacing=8, halign=Gtk.Align.CENTER)
            retry = Gtk.Button(label="Try again")
            retry.connect("clicked", lambda _b: self.start())
            close = Gtk.Button(label="Close")
            close.connect("clicked", lambda _b: self.quit())
            buttons.pack_start(retry, False, False, 0)
            buttons.pack_start(close, False, False, 0)
            self.error_box.pack_start(buttons, False, False, 0)
            inner.pack_start(self.error_box, False, False, 0)
            box.pack_start(inner, True, True, 0)
            return box

        def set_status(self, status, detail=""):
            self.status.set_text(status)
            self.detail.set_text(detail)
            return False

        def show_error(self, message, detail):
            log("error: " + message + ("\n" + detail if detail else ""))
            self.spinner.stop()
            self.spinner.hide()
            self.status.set_text(message)
            self.detail.set_text(f"Log: {LOG_FILE}")
            self.error_text.get_buffer().set_text(detail or "")
            self.error_box.set_no_show_all(False)
            self.error_box.show_all()
            return False

        # --- Starting the services, off the GTK thread

        def start(self):
            self.error_box.hide()
            self.spinner.show()
            self.spinner.start()
            self.set_status("Starting Argonaut's services…", "docker compose up")
            threading.Thread(target=self.bring_up, daemon=True).start()

        def bring_up(self):
            def status(text, detail=""):
                GLib.idle_add(self.set_status, text, detail)

            try:
                docker = find_docker()
                status("Checking Docker…")
                ensure_engine(docker)
                peers = refresh_sync_address()
                if peers:
                    status("Checking this machine's address…", "Peers reach it at " + peers)
                # Rebuilds only what changed, so this is quick after the first time.
                status("Starting Argonaut's services…", "docker compose up")
                run_docker(docker, ["compose", "up", "-d", "--build"],
                           "Docker couldn't start Argonaut's services.",
                           on_line=lambda line: status("Starting Argonaut's services…", line))
                status("Waiting for Argonaut to answer…", HEALTH_URL)
                wait_for_health(docker)
                GLib.idle_add(self.show_app)
            except LaunchError as error:
                GLib.idle_add(self.show_error, error.message, error.detail)
            except Exception as error:  # anything unexpected still ends on the error screen
                GLib.idle_add(self.show_error, "Argonaut couldn't start.", repr(error))

        # --- The app itself

        def show_app(self):
            if self.view is None:
                self.view = self.make_view()
                self.stack.add_named(self.view, "app")
                self.view.show()
            self.view.load_uri(APP_URL)
            self.stack.set_visible_child_name("app")
            self.view.grab_focus()
            return False

        def make_view(self):
            manager = WebKit2.WebsiteDataManager(
                base_data_directory=os.path.join(DATA_DIR, "webkit"),
                base_cache_directory=os.path.join(CACHE_DIR, "webkit"),
            )
            self.context = WebKit2.WebContext.new_with_website_data_manager(manager)
            self.context.connect("download-started", self.on_download)
            # The app checks spelling itself, with its own dictionaries.
            self.context.set_spell_checking_enabled(False)

            view = WebKit2.WebView.new_with_context(self.context)
            settings = view.get_settings()
            settings.set_enable_developer_extras(os.environ.get("ARGONAUT_DEVTOOLS") == "1")
            # No microphone for now: without it the page hides voice input.
            settings.set_enable_media_stream(False)
            settings.set_javascript_can_access_clipboard(True)
            settings.set_enable_back_forward_navigation_gestures(False)
            background = Gdk.RGBA()
            background.parse("#15181b")
            view.set_background_color(background)
            self.wire(view, self.window)
            view.connect("web-process-terminated", lambda v, _reason: v.reload())
            return view

        def wire(self, view, window):
            view.connect("notify::title",
                         lambda v, _p: window.set_title(v.get_title() or "Argonaut"))
            view.connect("decide-policy", self.on_policy)
            view.connect("create", self.on_create)
            view.connect("permission-request", self.on_permission)

        def on_permission(self, _view, request):
            # Nothing is granted: no microphone, camera, location or notifications for now.
            request.deny()
            return True

        # Links out of the app (a DOI, a link in a note) open in the everyday browser.
        def on_policy(self, _view, decision, kind):
            Kind = WebKit2.PolicyDecisionType
            if kind in (Kind.NAVIGATION_ACTION, Kind.NEW_WINDOW_ACTION):
                uri = decision.get_navigation_action().get_request().get_uri()
                if is_app(uri) or uri.startswith(("about:", "data:")):
                    return False
                decision.ignore()
                open_outside(uri)
                return True
            if kind == Kind.RESPONSE and not decision.is_mime_type_supported():
                decision.download()
                return True
            return False

        # A page of the app's own, like a paper's PDF, gets a window of its own.
        def on_create(self, view, _action):
            child = WebKit2.WebView(related_view=view)
            child.set_settings(view.get_settings())
            window = Gtk.ApplicationWindow(application=self, title="Argonaut")
            if os.path.isfile(ICON):
                window.set_icon_from_file(ICON)
            window.set_default_size(1000, 800)
            window.add(child)
            self.wire(child, window)
            child.connect("ready-to-show", lambda _c: window.show_all())
            child.connect("close", lambda _c: window.destroy())
            return child

        # Exports and downloaded papers: asks where to save, starting in Downloads.
        def on_download(self, _context, download):
            download.connect("decide-destination", self.on_destination)
            download.connect("finished", lambda d: log("saved " + (d.get_destination() or "")))
            download.connect("failed", lambda _d, error: log("download failed: " + error.message))

        def on_destination(self, download, suggested):
            dialog = Gtk.FileChooserNative(
                title="Save", transient_for=self.window, action=Gtk.FileChooserAction.SAVE,
                accept_label="Save", cancel_label="Cancel", do_overwrite_confirmation=True)
            folder = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
            if folder and os.path.isdir(folder):
                dialog.set_current_folder(folder)
            dialog.set_current_name(suggested or "download")
            if dialog.run() == Gtk.ResponseType.ACCEPT:
                download.set_allow_overwrite(True)
                download.set_destination(dialog.get_uri())
            else:
                download.cancel()
            dialog.destroy()
            return True

        # --- Window size and place, kept between runs

        def place_window(self):
            try:
                with open(BOUNDS_FILE, encoding="utf-8") as file:
                    bounds = json.load(file)
                self.window.set_default_size(max(480, int(bounds["width"])), max(400, int(bounds["height"])))
                if bounds.get("maximized"):
                    self.window.maximize()
            except (OSError, ValueError, KeyError, TypeError):
                self.window.set_default_size(1400, 900)

        def save_bounds(self, window, _event):
            try:
                os.makedirs(CONFIG_DIR, exist_ok=True)
                width, height = window.get_size()
                with open(BOUNDS_FILE, "w", encoding="utf-8") as file:
                    json.dump({"width": width, "height": height, "maximized": window.is_maximized()}, file)
            except OSError:
                pass
            return False

    return Argonaut().run([sys.argv[0]])


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--stop":
        return stop()
    if len(sys.argv) > 1 and sys.argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        return 0
    try:
        return main_window()
    except (ImportError, ValueError) as error:
        message = (
            "Argonaut's window needs GTK 3 and WebKitGTK for Python: "
            "sudo apt-get install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1\n" + str(error)
        )
        log(message)
        print(message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
