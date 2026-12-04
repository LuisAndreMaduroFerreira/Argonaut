# Decentralised sync: plan

Status: **proposal, for approval.** No code changes until approved.

## 1. What we are building

Argonaut today has a master: the Windows PC holds the database. The Ubuntu machine either uses it through the browser or keeps a read-only standby copy. This plan removes the master.

- **Peers.** The Windows app and the Ubuntu app are equal *peers*. Each runs its own Argonaut and its own Postgres. More peers can join later.
- **Events.** Every change becomes an **event** in the peer's log. Peers exchange events over Argonaut's own connector: HTTPS with mutual TLS on its own port (8795), no extra software. LAN first; the internet later.
- **Rules, as agreed:**

| Data | Rule |
|---|---|
| **Notes and work pages** (title, text, tags, language) | A change that only *continues* what a peer has is accepted silently. A peer with no edits of its own never sees a dialog. Parallel edits open a **merge review** on every peer that has its own edits. Confirming sends a **proposal**. Every peer reviews; accepting as-is is a vote, any edit starts a new round. The note is **settled** when every peer has accepted the same proposal. A peer that was off gets the review dialog when it restarts. Editing a note while it's in review makes a new proposal. |
| **Folders and moves** (note groups, a note's folder and position, paper folders, papers) | Like a closed file: always accepted, no dialog. Parallel changes are decided the same way on every peer (later Lamport time, then peer id). |
| **Tests and tasks** (tests, test folders, attempts, tasks, subtasks, completions) | Never synced. Each peer keeps its own forever. |
| **Interface state** (`app_state`: tabs, theme, panel) | Never synced: each peer, and each screen, has its own. |
| **Browser version** | Not a peer and has no vote. It shows its host's data, takes every update without question, and its saves are edits on the host. If a save clashes with a newer host version, the **browser** opens the merge review, and its decision counts as the host's vote. |
| **A peer gone for good** | Settings › Peers › **Forget this peer**: it stops counting in reviews, and pending reviews are re-evaluated. |

Assumptions to confirm (not discussed yet):

- **Images in notes** travel with the note: a peer fetches a missing image from the peer that has it.
- **Spelling "keep my spelling" words** are add-only and shared between peers (a union, so never a conflict).

## 2. Ideas used

- **Peer id.** A random UUID created once per installation, plus a display name ("Windows", "Ubuntu").
- **Event.** `{ id, peer, seq, lamport, parents[], kind, subject, body, at }`.
  - `seq` counts this peer's own events: 1, 2, 3…
  - `lamport` is a **Lamport clock**: one more than the highest number this peer has seen. Tie-breaks use it, never wall-clock time, so clock skew between machines can't change outcomes.
  - `parents` are the event ids this change builds on, for the same note or folder. It works like git commits.
- **Heads.** For each note, the events nobody builds on yet.
  - One head: the note is in a single, known state.
  - Two or more heads: parallel edits exist, so a review is needed.
- **Continues.** An incoming event whose parents are this peer's current heads simply extends what the peer has. It's applied silently.

## 3. Event kinds

| Kind | Subject | Body |
|---|---|---|
| `note.created` | note id | title, content, tags, language, group, position |
| `note.edited` | note id | the full new title/content/tags/language. Full text, not a diff, so every event can be checked on its own. |
| `note.deleted` | note id | — |
| `note.proposed` | note id | the merged title/content/tags/language, plus the heads it resolves and a **round** number |
| `note.accepted` | note id | the proposal event id |
| `group.created` / `group.renamed` / `group.moved` / `group.deleted` | group id | name, parent, section |
| `note.filed` | note id | group, position (a move: always accepted) |
| `paper.added` / `paper.renamed` / `paper.moved` / `paper.deleted`, `paper_folder.*` | paper or folder id | details; the PDF bytes are fetched like images |
| `word.kept` | the word | language |
| `peer.joined` / `peer.forgotten` | peer id | name |

## 4. How a note settles

```mermaid
stateDiagram-v2
    [*] --> Settled
    Settled --> Settled: an event that continues what we have (applied silently)
    Settled --> Diverged: an event made in parallel with our own edits
    Diverged --> Reviewing: you open the pop-up's dialog
    Reviewing --> Proposed: you confirm a merge (note.proposed, round n)
    Proposed --> Proposed: another peer accepts as is (note.accepted)
    Proposed --> Reviewing: another peer, or you, edit it (new proposal, round n+1)
    Proposed --> Settled: every peer has accepted the same proposal
```

- **Who votes.** Every peer that is known and not forgotten. A peer with no own edits since the last settled version accepts a proposal automatically: it had nothing open, so nothing of its own can be lost.
- **Two proposals at once.** If two peers confirm in parallel, the proposal with the higher Lamport time (then peer id) is the current one. The other peer sees "a newer proposal arrived" and reviews again. Every peer picks the same proposal, so rounds converge.
- **While waiting.** The note stays editable and shows "in review · waiting for Ubuntu". An edit creates a new proposal (round + 1).
- **A peer that was off.** When it restarts, it pulls the missed events, finds the note proposed but not accepted by itself, and opens the review dialog straight away.

## 5. The review dialog

- **A three-way view:**
  - **base:** the last version all sides had;
  - **mine:** this peer's text;
  - **theirs:** the incoming text or proposal.
- **Highlights:** additions in green, deletions struck through in red. A changed passage is shown as a deletion beside an addition, at word level inside a line.
- **Per change:** keep mine, take theirs, or both. You can also edit the result directly.
- **Buttons:**
  - **Accept as is:** a vote, possible only when there is a proposal and you haven't touched it;
  - **Confirm merge:** sends a new proposal;
  - **Later:** closes the dialog and keeps the pop-up.
- **Where it appears:** the pop-up sits in the bottom stack, like the save alert, and reads "Incoming changes to *Note title* · Review". In the browser version it appears only for the browser's own clashing save (section 1).
- **Diff engine.** A word-level Myers diff is about 120 lines, needs no new dependency, and gets its own tests. Alternatively, the `diff` npm package (well known, about 40 KB) would mean a download that you'd need to approve. My recommendation: write our own, since nothing installed does this.

## 6. Database changes

Migration `0006_sync.sql`:

- `peers (id uuid primary key, name, is_self bool, base_url, secret_hash, forgotten_at, last_seen_at)`
- `events (id uuid primary key, peer uuid, seq bigint, lamport bigint, kind, subject uuid/text, parents uuid[], body jsonb, at timestamptz, unique (peer, seq))`
- `event_cursors (peer uuid primary key, last_seq bigint)`: how far this peer has read each other peer's log.
- `note_sync (note_id primary key, heads uuid[], settled_event uuid, proposal uuid, round int, votes uuid[])`: the review state, derived from the events and kept for fast reads.
- Notes, groups, papers and the rest stay as they are: they are the *current state*, kept up to date as events are applied. The screens keep reading them as today, so most of the UI and API is unchanged.

## 7. Server changes

- **`server/src/events.ts` (new):** append a local event (inside the same transaction as the change itself), apply an incoming event, compute heads, and handle the Lamport clock.
- **Writing:**
  - The note, group and paper routes go through `events.ts`. They write the event and update the current state together.
  - Today's `baseUpdatedAt` conflict check becomes "do my parents match the heads?". The newest-wins / "Older copy" logic is removed.
- **`server/src/sync.ts` (new), as built:**
  - Its own HTTPS server on `SYNC_PORT` (default 8795), separate from the app, with mutual TLS 1.3. Each installation makes its own Ed25519 certificate once (`certificate.ts`).
  - `GET /sync/heads`, `GET /sync/events?peer=&after=` (the catch-up feed, in pages, for every origin peer, so events relay), `GET /sync/attachments/:id` and `GET /sync/papers/:id/file`.
  - A worker polls every paired peer every `SYNC_INTERVAL_MS` (2 s), pulls what it lacks, applies it in Lamport order, then fetches missing images and PDFs.
- **Peer authentication, as built:**
  - Pairing: Settings › Peers › **Show a code** on one PC shows a 12-character code, good once for 10 minutes (5 tries). On the other PC you enter this PC's address and the code.
  - Both sides prove they know the code with an HMAC over both certificate fingerprints, so a machine in the middle can't pair itself in. Each then pins the other's certificate fingerprint.
  - Every later request must present the pinned certificate; anything else gets 401. **Forget** drops the pin.
  - The browser sign-in is unchanged, and the browser version can't reach `/api/sync`.
- **Kept as is:** `remoteAccess.ts` and the sessions; `changes.ts` and the SSE stream to the browser (it now also announces review changes).

## 8. Client changes

- **`src/hooks/useSync.ts` (new):** loads the reviews waiting for this peer and listens for review events.
- **Incoming changes:**
  - An open note that isn't focused takes an incoming continuing change straight away; the screen just updates. This works today through live updates.
  - The focused note shows the pop-up instead and holds the text you're typing.
- **New components:** `ReviewPopup.tsx` and `MergeReviewDialog.tsx`; the Myers diff goes in `shared/diff.ts`.
- **Sidebar badges:** "in review" and "waiting for Ubuntu" on notes.
- **Settings › Peers:** list, pair, forget.
- **Removed:** `useSaveConflict`'s newest-wins path and the "Older copy" notes. The `ConnectionBar` and **Save all** stay, for the browser version.
- **Shortcuts page:** add the review dialog's keys.

## 9. Moving today's data over

1. **Back up** the real database (`pg_dump`, as before every deploy).
2. **Windows becomes the first peer.** Migration 0006 creates its peer id and turns every existing note, group, paper and kept word into a starting event, so the log describes today's state exactly.
3. **Ubuntu stops being a standby:**
   - On Windows: drop the replication slot `ubuntu_standby`.
   - On Ubuntu: remove the standby setup (`linux/install.sh` in a new "peer" mode), install Argonaut and its own Postgres, and pair with Windows.
   - Ubuntu then pulls the whole log and builds the same state.
4. **Retire what's no longer needed:**
   - `linux/promote.sh` and `scripts/share-database.ps1`;
   - **port 5433 published to the tailnet.** This also removes the open finding that the database is exposed with the default password.
5. **Tests and tasks** stay where they are, on Windows. Ubuntu starts with none of its own, as agreed.

## 10. Phases (each ends with all checks passing and a demo)

| Phase | Delivers | Tests |
|---|---|---|
| 1. Event log (built) | migration 0006, `events.ts`, notes/groups/papers write events; starting events from current data | API tests: every write produces exactly one event; replaying the log rebuilds the same state |
| 2. Two peers syncing (built) | `sync.ts`, pairing, catch-up and live stream, blobs, folders always accepted, tie-breaks | two APIs on two throwaway databases in one test run: edits on A appear on B, B off then on catches up, parallel folder moves end identical |
| 3. Reviews (built) | `review.ts`, heads, proposals, rounds, votes, auto-accept, forget peer | three-peer tests: parallel edits → review → all accept → settled; edit during review → round 2; offline peer reviews on restart |
| 4. Review UI (built) | pop-up, merge dialog, diff, badges, Settings › Peers | unit tests for the diff; browser-checked: focused note holds, open note updates, dialog highlights and confirm |
| 5. Browser version | host's data, its save clashes reviewed in the browser and counted as the host's vote | share tests extended |
| 6. Ubuntu cut-over | scripts in peer mode, retire standby and port 5433, docs | run on the real Ubuntu with you |

Size: phases 1–5 are a large change, roughly 2,000–2,500 lines with their tests. Phases 1–3 make up most of the risk, and phase 6 needs you at both machines.

## 11. Risks and how the plan handles them

- **The log grows forever.** After a note settles, older events for it can be squashed into one snapshot event. Do this in a later phase, once real growth is visible.
- **A peer is gone for good.** "Forget this peer" (section 1).
- **Two peers can't see each other but the browser can see both.** The browser isn't a peer, so it never relays.
- **Clock differences between machines.** Lamport clocks, never wall time, decide tie-breaks.
- **Images and PDFs.** They're fetched lazily, so a note can arrive before its image. The image shows a "fetching from Windows…" placeholder until it arrives.
- **Mistakes in the merge logic could lose text.** Every proposal keeps all the heads it resolves in the log, so any earlier version can be recovered. A "history" view of a note is cheap to add later.
