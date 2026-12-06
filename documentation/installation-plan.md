# Installation plan: Argonaut as peers (Windows + Ubuntu)

How to install Argonaut on two machines that share notes as **equal peers**, with no main machine.
It replaces the earlier set-up, where the Ubuntu machine opened the Windows PC's Argonaut through
Tailscale and kept a read-only copy of its database.

The design is in [decentralised-sync-plan.md](decentralised-sync-plan.md). In short:
- Each machine runs the whole of Argonaut, with a database of its own.
- The machines exchange **events** through Argonaut's own connector: HTTPS with mutual TLS on
  port **8795**, on the local network. They pair once with a one-time code, and after that each
  only accepts the other's pinned certificate.
- Notes edited on both machines at once go through a **merge review** until both accept the
  same text. Folders, moves, papers and kept spellings are simply taken. **Tests and tasks stay
  on each machine.**

```mermaid
flowchart LR
  subgraph W["Windows PC"]
    wapp["Argonaut window"] --> wapi["argonaut-api :8787 (this PC only)"]
    wapi --> wdb[("argonaut-db")]
    wsync["sync connector :8795"]
  end
  subgraph U["Ubuntu"]
    uapp["Argonaut window"] --> uapi["argonaut-api :8787 (this machine only)"]
    uapi --> udb[("argonaut-db")]
    usync["sync connector :8795"]
  end
  wsync <-- "mutual TLS, pinned certificates, local network" --> usync
```

## Where things stand (2026-12-04)

| Part | State |
|---|---|
| Event log, migration `0006_sync.sql` | Built, tested, **deployed on the Windows PC** (after a backup to `D:\Argonaut backups`) |
| Connector, pairing, catch-up, images and PDFs | Built and tested; running inside the Windows container, **not yet reachable from the network** |
| Merge review, pop-ups, badges, Settings › Peers | Built, tested, browser-checked with two test peers |
| Ubuntu standby (`share-windows.ps1`, `share-database.ps1`, replication) | Never set up on this PC: no replication slot, no Tailscale Serve. Nothing to undo here |
| Publishing port 8795 (`docker-compose.yml`, `.env.example`) | **Done** (2026-12-05): set `SYNC_ADDRESS` and `SYNC_BIND` in `.env` |
| Firewall rules, peer-mode install on Ubuntu | **To do**: the rest of the script changes in [step 6](#6-script-changes-to-make); until then, do those steps by hand |

## 1. Before you start

- **Both machines on the same local network**, each with a fixed address. Reserve both in the
  router's DHCP settings, for example `192.168.1.10` (Windows) and `192.168.1.20` (Ubuntu).
  A peer that changes address is found again the next time it connects (the connector sends its
  own address), but a fixed address avoids the wait.
- **Windows PC:** Argonaut already installed (`scripts\install.ps1`), Docker Desktop running.
- **Ubuntu:** 22.04 or newer, about 6 GB free for the images (whisper's model alone is 148 MB),
  `git`, and a GitHub login that can clone the repository.
- **A backup of the Windows database**, made just before:

  ```powershell
  .\scripts\backup.ps1 -Destination 'D:\Argonaut backups' -Keep 30
  ```

> **Never copy a database from one peer to start another.** The database holds the machine's
> identity (its peer id and its private key). A copy would be a second machine claiming to be the
> first. Ubuntu starts from an empty database and receives every note through pairing.

## 2. Windows PC

1. **Get the current code** and let the launcher rebuild:

   ```powershell
   git pull
   ```

   Then open Argonaut from the desktop shortcut. It runs `docker compose up -d --build`, and the
   API applies any new migration when it starts.
2. **Say where peers reach this PC.** In `.env`:

   ```ini
   SYNC_ADDRESS=192.168.1.10:8795
   SYNC_BIND=192.168.1.10
   ```

   `SYNC_ADDRESS` is what this PC tells its peers. `SYNC_BIND` is the one network address the
   connector is published on. The app itself (port 8787) and the database (port 5433) stay on
   this PC only.
3. **Open the port to the local network only:**

   ```powershell
   New-NetFirewallRule -DisplayName 'Argonaut peers' -Direction Inbound -Protocol TCP -LocalPort 8795 -Profile Private -RemoteAddress LocalSubnet -Action Allow
   ```

   The Windows network must be set to **Private**; on a Public network the rule does nothing.
4. **Restart Argonaut** so the container picks up `.env` (`Argonaut.exe --stop`, then the
   shortcut).
5. **Give this PC a name** peers will see: sidebar › **Peers** › *Name other peers see*, for
   example `Windows`.
6. **Nightly backups**, if not set up yet:

   ```powershell
   .\scripts\install-backup-task.ps1 -Destination 'E:\Argonaut backups'
   ```

## 3. Ubuntu

1. **Clone the repository:**

   ```bash
   git clone <repository URL> argonaut && cd argonaut
   ```

2. **Install in peer mode:**

   ```bash
   bash linux/install.sh --peer
   ```

   The installer (see [step 6](#6-script-changes-to-make)):
   - offers to install Docker with its compose plugin;
   - writes `.env`, with a random `POSTGRES_PASSWORD` and `SYNC_ADDRESS`/`SYNC_BIND` set to this
     machine's local address (it asks to confirm it). The assistant's key is optional;
   - builds and starts the four containers. The first build takes several minutes, because it
     compiles whisper.cpp;
   - opens port 8795 to the local network only:
     `sudo ufw allow from 192.168.1.0/24 to any port 8795 proto tcp` (when `ufw` is active);
   - adds **Argonaut** to the applications menu. It opens `http://localhost:8787` in its own
     window.
3. **Open Argonaut** from the menu and name this machine: sidebar › **Peers** › `Ubuntu`.

## 4. Pairing

The full routine, step by step for each machine and with the API calls a coding agent can run,
is in [pairing.md](pairing.md). In short:

1. On the **Windows PC**: sidebar › **Peers** › **Show a code**. The code works once, for
   10 minutes.
2. On **Ubuntu**: sidebar › **Peers** › *Other PC's address* `192.168.1.10:8795`, *Its code*,
   then **Pair**.
3. Both dialogs now list the other machine under **Paired**, "connected just now". Within a few
   seconds Ubuntu has every note, group, paper (with its PDF), image and kept spelling. Tests
   and tasks stay where they were made.

Pairing works in either direction; what matters is that the machine showing the code is
reachable from the one typing it.

## 5. Checking it works

| Check | Expected |
|---|---|
| Note count in the sidebar | The same on both |
| Edit a note on Windows, save, with the note **closed** on Ubuntu | Ubuntu shows the new text within about 2 s |
| Edit it again on Windows while Ubuntu has it **open in front** | Ubuntu keeps its text and shows "Incoming changes · Review" |
| Edit the same note on both without saving, then save both | Each gets a merge review; confirming on one sends a proposal the other accepts or changes; both end with the same text |
| Move a note to another group on Ubuntu | Moved on Windows too, no question asked |
| Turn Ubuntu off, edit on Windows, turn it back on | Ubuntu catches up when it starts; a note edited on both opens its review straight away |
| A test attempt or a ticked task on one machine | Not on the other |
| From a third device: `curl -k https://192.168.1.10:8795/sync/heads` | 401: no pinned certificate |

## 6. Script changes to make

This is phase 6 of the sync plan. The first two rows are done; the rest isn't built yet.

| File | Change |
|---|---|
| `docker-compose.yml` | **Done.** `argonaut-api` publishes `${SYNC_BIND:-127.0.0.1}:8795:8795` and passes `SYNC_PORT`, `SYNC_ADDRESS`. Unset, the connector stays on the machine itself, so nothing is exposed by accident. Update the comment about Tailscale Serve |
| `.env.example` | **Done.** `SYNC_ADDRESS`, `SYNC_BIND`, with what each is for |
| Launchers (`Launcher.cs`, `launcher/argonaut.py`, `launcher/argonaut-macos.sh`) | **Done** (2026-12-05; macOS 2026-12-06). With `SYNC_AUTO=1`, every start finds the local-network address and rewrites `SYNC_ADDRESS`/`SYNC_BIND`, so a fixed address is no longer required |
| `scripts/install.ps1` | Ask for the LAN address (offer the one Windows reports for the Private network), write both settings, add the firewall rule; `-NoPeers` skips all of it |
| `linux/install.sh` | A `--peer` mode as in [section 3](#3-ubuntu); the current standby steps (Tailscale, replication, `ubuntu.env`) go |
| `linux/argonaut.sh` | Opens `http://localhost:8787` instead of the Windows PC's Tailscale name |
| `linux/common.sh`, `linux/status.sh`, `linux/backup.sh` | Status reads `/api/sync` (peers, last seen, problems) instead of replication lag; backup dumps the local database like `scripts/backup.ps1` |
| Removed | `linux/promote.sh`, `scripts/share-database.ps1`, the replication half of `scripts/share-windows.ps1`, `linux/ubuntu.env` handling. With two peers each holding everything, there is nothing to promote |
| `server/src/sync.ts` + a script | After restoring a backup, give the machine a new peer id and certificate, so its peers take its events again ([section 7](#7-if-something-goes-wrong)) |
| `README.md` | "A second machine (Ubuntu)" rewritten around this plan; the newest-wins and "Older copy" text goes |

**Kept:** the browser version (`scripts/share-windows.ps1` publishing the app with Tailscale Serve
and `scripts/set-password.ps1`) for a device that isn't a peer, such as a phone. Whether to keep
Tailscale for it or replace it later with the connector's internet mode is still your call.

## 7. If something goes wrong

- **A peer misbehaves:** sidebar › **Peers** › **Forget…**. Its certificate is dropped at once
  and it can't connect again until paired anew. Nothing it already sent is removed.
- **Ubuntu went wrong during set-up:** it holds nothing that Windows doesn't. Forget it on
  Windows, then on Ubuntu `docker compose down -v` (this deletes Ubuntu's database volume) and
  install again.
- **The Windows database itself, before pairing:** restore the backup taken in step 1, as under
  *Everyday commands* in the [README](../README.md#everyday-commands).
- **After pairing, take care restoring an older backup.** It rewinds that machine's event
  counter, and its peer would skip the next events as already seen. Until a "new identity after
  a restore" step exists (in [step 6](#6-script-changes-to-make)), the safe way back is: restore,
  forget the machine on the other peer, and pair again once it has a new identity.

## 8. Later: over the internet

The connector already does mutual TLS with pinned certificates, so the security doesn't change;
only reaching the other machine does. Options, to decide then:
- forward port 8795 on one router to its machine (the other connects out to it);
- a small relay both machines connect out to;
- a VPN of your choice (WireGuard) between the two.
