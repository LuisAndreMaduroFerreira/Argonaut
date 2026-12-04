import type { PoolClient } from "pg";
import { pool, withTransaction } from "./db.js";
import { HttpError, InputError } from "./errors.js";
import { selfPeerId } from "./events.js";
import { isObject, isUuid } from "./input.js";
import { isNoteLanguage } from "./spelling.js";

// Reviews of notes edited on several peers at once (documentation/decentralised-sync-plan.md).
//
// A note's history is a graph of events, each holding the whole note. When two peers edit in
// parallel the note has two heads with different text: a clash, which every peer that edited
// it reviews. Confirming a merge records a `note.proposed` event: the merged note, built on the
// heads it resolves, naming its competitors (the peers whose edits it resolves). Each competitor
// then reviews the proposal: accepting it as it is records `note.accepted`; changing it records
// a new proposal, the next round. The note is settled once every competitor has accepted the
// same proposal. Peers that didn't edit it take every version as it comes, without questions.

export interface NoteVersion {
  title: string;
  content: string;
  tags: string[];
  language: string;
}

interface NoteEvent {
  id: string;
  peer: string;
  lamport: number;
  kind: string;
  parents: string[];
  body: Record<string, unknown>;
}

const CONTENT_KINDS = new Set(["note.created", "note.edited", "note.proposed", "note.accepted", "note.deleted"]);

const versionOf = (event: NoteEvent | undefined): NoteVersion | null =>
  !event || event.kind === "note.deleted"
    ? null
    : {
        title: String(event.body.title ?? ""),
        content: String(event.body.content ?? ""),
        tags: Array.isArray(event.body.tags) ? event.body.tags.map(String) : [],
        language: String(event.body.language ?? ""),
      };

const sameVersion = (a: NoteVersion | null, b: NoteVersion | null) => JSON.stringify(a) === JSON.stringify(b);

async function history(client: PoolClient | typeof pool, noteId: string): Promise<Map<string, NoteEvent>> {
  const result = await client.query<{ id: string; peer: string; lamport: string; kind: string; parents: string[]; body: Record<string, unknown> }>(
    "SELECT id, peer, lamport, kind, parents, body FROM events WHERE subject = $1 AND kind = ANY($2)",
    [noteId, [...CONTENT_KINDS]],
  );
  return new Map(result.rows.map((row) => [row.id, { ...row, lamport: Number(row.lamport) }]));
}

function ancestors(events: Map<string, NoteEvent>, id: string): Set<string> {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const parent of events.get(next)?.parents ?? []) stack.push(parent);
  }
  return seen;
}

// The newest event every head descends from: what the parallel edits started from.
function commonBase(events: Map<string, NoteEvent>, heads: string[]): NoteEvent | undefined {
  const [first, ...rest] = heads.map((head) => ancestors(events, head));
  if (!first) return undefined;
  const shared = [...first].filter((id) => rest.every((set) => set.has(id)));
  return shared.map((id) => events.get(id)!).filter(Boolean).sort((a, b) => b.lamport - a.lamport)[0];
}

// The proposal a head stands on: itself, or the proposal it accepts.
function proposalOf(events: Map<string, NoteEvent>, head: NoteEvent | undefined): NoteEvent | undefined {
  if (!head) return undefined;
  if (head.kind === "note.proposed") return head;
  if (head.kind === "note.accepted" && typeof head.body.proposal === "string") return events.get(head.body.proposal);
  return undefined;
}

const competitorsOf = (proposal: NoteEvent) =>
  Array.isArray(proposal.body.competitors) ? proposal.body.competitors.map(String) : [proposal.peer];

function votesFor(events: Map<string, NoteEvent>, proposal: NoteEvent): Set<string> {
  const votes = new Set([proposal.peer]);
  for (const event of events.values()) {
    if (event.kind === "note.accepted" && event.body.proposal === proposal.id) votes.add(event.peer);
  }
  return votes;
}

export type ReviewState =
  | { state: "clash"; noteId: string; title: string; from: string[] }
  | { state: "proposal"; noteId: string; title: string; from: string[]; round: number }
  | { state: "waiting"; noteId: string; title: string; waitingFor: string[]; round: number };

interface Situation {
  events: Map<string, NoteEvent>;
  heads: NoteEvent[];
  self: string;
  review: ReviewState | null;
}

async function situation(noteId: string, names: Map<string, string>, forgotten: Set<string>): Promise<Situation> {
  const self = await selfPeerId();
  const events = await history(pool, noteId);
  const headIds = (await pool.query<{ heads: string[] }>("SELECT heads FROM note_sync WHERE note_id = $1", [noteId])).rows[0]?.heads ?? [];
  const heads = headIds.map((id) => events.get(id)).filter((event): event is NoteEvent => Boolean(event));
  const name = (peer: string) => names.get(peer) ?? `Peer ${peer.slice(0, 8)}`;
  const titleOf = (event: NoteEvent | undefined) => versionOf(event)?.title || "Untitled";

  const distinct = heads.filter((head, i) => heads.findIndex((other) => sameVersion(versionOf(other), versionOf(head))) === i);
  if (distinct.length > 1) {
    const from = [...new Set(heads.filter((head) => head.peer !== self).map((head) => name(head.peer)))];
    return { events, heads, self, review: { state: "clash", noteId, title: titleOf(heads[0]), from } };
  }
  const proposal = proposalOf(events, heads.sort((a, b) => b.lamport - a.lamport)[0]);
  if (!proposal) return { events, heads, self, review: null };
  const competitors = competitorsOf(proposal).filter((peer) => !forgotten.has(peer));
  const votes = votesFor(events, proposal);
  const missing = competitors.filter((peer) => !votes.has(peer));
  if (missing.length === 0) return { events, heads, self, review: null };
  const round = Number(proposal.body.round ?? 1);
  if (missing.includes(self)) {
    return { events, heads, self, review: { state: "proposal", noteId, title: titleOf(proposal), from: [name(proposal.peer)], round } };
  }
  return { events, heads, self, review: { state: "waiting", noteId, title: titleOf(proposal), waitingFor: missing.map(name), round } };
}

async function peerNames(): Promise<{ names: Map<string, string>; forgotten: Set<string> }> {
  const result = await pool.query<{ id: string; name: string; forgotten_at: Date | null }>("SELECT id, name, forgotten_at FROM peers");
  return {
    names: new Map(result.rows.map((row) => [row.id, row.name])),
    forgotten: new Set(result.rows.filter((row) => row.forgotten_at).map((row) => row.id)),
  };
}

// Every note that needs this peer's review, or waits on another peer's.
export async function listReviews(): Promise<ReviewState[]> {
  const { names, forgotten } = await peerNames();
  // Only notes that have ever had two heads or a proposal can be in review.
  const candidates = await pool.query<{ note_id: string }>(
    `SELECT note_id FROM note_sync WHERE cardinality(heads) > 1
     UNION SELECT DISTINCT subject::uuid FROM events WHERE kind = 'note.proposed'`,
  );
  const reviews: ReviewState[] = [];
  for (const { note_id } of candidates.rows) {
    const { review } = await situation(note_id, names, forgotten);
    if (review) reviews.push(review);
  }
  return reviews;
}

export interface ReviewDetail {
  review: ReviewState | null;
  base: NoteVersion | null;
  mine: NoteVersion | null;
  theirs: NoteVersion | null;
  theirsFrom: string;
  proposal: { id: string; round: number } | null;
}

// What the review dialog compares: the version both sides started from, this peer's, and the
// incoming one (another peer's edit, or the proposal to accept).
export async function reviewDetail(noteId: string): Promise<ReviewDetail> {
  if (!isUuid(noteId)) throw new HttpError(404, "No such note");
  const { names, forgotten } = await peerNames();
  const { events, heads, self, review } = await situation(noteId, names, forgotten);
  const current = await pool.query<NoteVersion & { id: string }>("SELECT id, title, content, tags, language FROM notes WHERE id = $1", [noteId]);
  const mineNow = current.rows[0] ? { title: current.rows[0].title, content: current.rows[0].content, tags: current.rows[0].tags, language: current.rows[0].language } : null;
  const name = (peer: string) => names.get(peer) ?? `Peer ${peer.slice(0, 8)}`;

  if (review?.state === "clash") {
    const theirs = heads.filter((head) => !sameVersion(versionOf(head), mineNow)).sort((a, b) => b.lamport - a.lamport)[0];
    return {
      review,
      base: versionOf(commonBase(events, heads.map((head) => head.id))),
      mine: mineNow,
      theirs: versionOf(theirs),
      theirsFrom: theirs ? name(theirs.peer) : "",
      proposal: null,
    };
  }
  const proposal = proposalOf(events, [...heads].sort((a, b) => b.lamport - a.lamport)[0]);
  if (review?.state === "proposal" && proposal) {
    // This peer's own version before the proposal: its newest own event the proposal builds on.
    const own = [...ancestors(events, proposal.id)]
      .map((id) => events.get(id)!)
      .filter((event) => event && event.peer === self && event.id !== proposal.id)
      .sort((a, b) => b.lamport - a.lamport)[0];
    return {
      review,
      base: versionOf(commonBase(events, proposal.parents)),
      mine: versionOf(own) ?? mineNow,
      theirs: versionOf(proposal),
      theirsFrom: name(proposal.peer),
      proposal: { id: proposal.id, round: Number(proposal.body.round ?? 1) },
    };
  }
  return { review, base: null, mine: mineNow, theirs: null, theirsFrom: "", proposal: null };
}

function readVersion(body: unknown): NoteVersion {
  if (!isObject(body)) throw new InputError("Send the merged note");
  const { title, content, tags, language } = body;
  if (
    typeof title !== "string" ||
    typeof content !== "string" ||
    !Array.isArray(tags) ||
    !tags.every((tag) => typeof tag === "string") ||
    !(language === undefined || isNoteLanguage(language))
  ) {
    throw new InputError("Invalid merged note");
  }
  return { title, content, tags, language: (language as string | undefined) ?? "" };
}

// Records an event of this peer for a note, builds it on the current heads, and puts its version
// into the note itself, all in one transaction.
async function recordAndApply(
  client: PoolClient,
  noteId: string,
  kind: "note.proposed" | "note.accepted",
  version: NoteVersion,
  extra: Record<string, unknown>,
): Promise<number> {
  const heads = (await client.query<{ heads: string[] }>("SELECT heads FROM note_sync WHERE note_id = $1 FOR UPDATE", [noteId])).rows[0]?.heads ?? [];
  const now = Date.now();
  const recorded = await client.query<{ id: string }>("SELECT argonaut_record($1, $2, $3, $4, NULL) AS id", [
    kind,
    noteId,
    { ...version, updatedAt: now, ...extra },
    heads,
  ]);
  const id = recorded.rows[0]!.id;
  await client.query("SELECT set_config('argonaut.applying', 'on', true)");
  await client.query(
    `INSERT INTO notes (id, title, content, tags, language, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags,
       language = EXCLUDED.language, updated_at = EXCLUDED.updated_at`,
    [noteId, version.title, version.content, version.tags, version.language, now],
  );
  await client.query(
    `INSERT INTO note_sync (note_id, heads) VALUES ($1, ARRAY[$2::uuid]) ON CONFLICT (note_id) DO UPDATE SET heads = EXCLUDED.heads`,
    [noteId, id],
  );
  await client.query("SELECT set_config('argonaut.applying', 'off', true)");
  return now;
}

// Confirms a merge: the merged note becomes a proposal every competitor reviews. Competitors are
// the peers whose edits it resolves: those that edited the note since the version the merge
// started from (the heads' common base, or, for a save that clashed, the version it was opened at).
export async function propose(noteId: string, body: unknown): Promise<number> {
  if (!isUuid(noteId)) throw new HttpError(404, "No such note");
  const version = readVersion(body);
  const baseUpdatedAt = isObject(body) && typeof body.baseUpdatedAt === "number" ? body.baseUpdatedAt : null;
  const self = await selfPeerId();
  return withTransaction(async (client) => {
    const events = await history(client, noteId);
    const heads = (await client.query<{ heads: string[] }>("SELECT heads FROM note_sync WHERE note_id = $1", [noteId])).rows[0]?.heads ?? [];
    const base =
      [...events.values()].find((event) => baseUpdatedAt !== null && Number(event.body.updatedAt) === baseUpdatedAt) ??
      commonBase(events, heads);
    const since = [...events.values()].filter((event) => !base || event.lamport > base.lamport);
    const previous = proposalOf(events, heads.map((id) => events.get(id)!).filter(Boolean).sort((a, b) => b.lamport - a.lamport)[0]);
    const competitors = [...new Set([self, ...since.map((event) => event.peer), ...(previous ? competitorsOf(previous) : [])])];
    const round = (previous ? Number(previous.body.round ?? 1) : 0) + 1;
    return recordAndApply(client, noteId, "note.proposed", version, { competitors, round });
  });
}

// Accepts the current proposal as it is.
export async function accept(noteId: string, body: unknown): Promise<number> {
  if (!isUuid(noteId)) throw new HttpError(404, "No such note");
  const proposalId = isObject(body) ? body.proposal : undefined;
  return withTransaction(async (client) => {
    const events = await history(client, noteId);
    const heads = (await client.query<{ heads: string[] }>("SELECT heads FROM note_sync WHERE note_id = $1", [noteId])).rows[0]?.heads ?? [];
    const head = heads.map((id) => events.get(id)!).filter(Boolean).sort((a, b) => b.lamport - a.lamport)[0];
    const proposal = proposalOf(events, head);
    if (!proposal || proposal.id !== proposalId) {
      throw new HttpError(409, "There's a newer version of this merge; review that one");
    }
    if (votesFor(events, proposal).has(await selfPeerId())) throw new HttpError(409, "This merge is already accepted here");
    return recordAndApply(client, noteId, "note.accepted", versionOf(proposal)!, { proposal: proposal.id });
  });
}

// The note as it was saved at a given moment (its updatedAt), from the event log: what a window
// with unsaved edits started from, for the review of an incoming change.
export async function versionAt(noteId: string, at: number): Promise<NoteVersion | null> {
  if (!isUuid(noteId) || !Number.isFinite(at)) return null;
  const result = await pool.query<NoteEvent>(
    `SELECT id, peer, lamport, kind, parents, body FROM events
     WHERE subject = $1 AND kind = ANY($2) AND (body->>'updatedAt')::numeric = $3 ORDER BY seq DESC LIMIT 1`,
    [noteId, [...CONTENT_KINDS], at],
  );
  return versionOf(result.rows[0]);
}
