import type { PoolClient } from "pg";
import { pool, withTransaction } from "./db.js";
import { isObject } from "./input.js";

// The event log of the decentralised sync (migration 0006, documentation/decentralised-sync-
// plan.md). This peer's own events are recorded by database triggers; this module reads the log
// for other peers and applies the events they send:
// - notes: an event that continues what this peer has (its parents include every current head)
//   is applied; one made in parallel only becomes another head, for the review to settle
//   (review.ts); proposals and acceptances of merges are notes too, holding the merged note;
// - groups, a note's place, papers and their folders: always accepted, last writer wins by
//   (Lamport time, peer id), so every peer ends with the same result whatever the arrival order;
// - kept spellings: added.

export interface SyncEvent {
  id: string;
  peer: string;
  seq: number;
  lamport: number;
  kind: string;
  subject: string;
  parents: string[];
  body: Record<string, unknown>;
  at: string;
}

interface EventRow {
  id: string;
  peer: string;
  seq: string;
  lamport: string;
  kind: string;
  subject: string;
  parents: string[];
  body: Record<string, unknown>;
  at: Date;
}

const toEvent = (row: EventRow): SyncEvent => ({
  id: row.id,
  peer: row.peer,
  seq: Number(row.seq),
  lamport: Number(row.lamport),
  kind: row.kind,
  subject: row.subject,
  parents: row.parents,
  body: row.body,
  at: row.at.toISOString(),
});

const UNIQUE_VIOLATION = "23505";

export async function selfPeerId(): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `WITH made AS (
       INSERT INTO peers (id, name, is_self)
       SELECT gen_random_uuid(), 'This PC', true WHERE NOT EXISTS (SELECT 1 FROM peers WHERE is_self)
       RETURNING id
     ), clock AS (
       INSERT INTO sync_clock (self_peer) SELECT id FROM made RETURNING self_peer
     )
     SELECT self_peer AS id FROM clock UNION ALL SELECT id FROM peers WHERE is_self`,
  );
  return result.rows[0]!.id;
}

// One peer's events after a given number, oldest first: what another peer catches up with.
export async function eventsAfter(peer: string, afterSeq: number, limit = 500): Promise<SyncEvent[]> {
  const result = await pool.query<EventRow>(
    "SELECT * FROM events WHERE peer = $1 AND seq > $2 ORDER BY seq LIMIT $3",
    [peer, afterSeq, limit],
  );
  return result.rows.map(toEvent);
}

// The whole log in the order events are applied: causes before effects.
export async function allEvents(): Promise<SyncEvent[]> {
  const result = await pool.query<EventRow>("SELECT * FROM events ORDER BY lamport, peer");
  return result.rows.map(toEvent);
}

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const orNull = <T>(value: unknown, check: (value: unknown) => value is T): T | null => (check(value) ? value : null);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// Last writer wins: true (and the key updated) when this event is newer than the last one
// applied to the key.
async function wins(client: PoolClient, key: string, event: SyncEvent): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO sync_lww (key, lamport, peer) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET lamport = EXCLUDED.lamport, peer = EXCLUDED.peer
     WHERE (sync_lww.lamport, sync_lww.peer::text) < (EXCLUDED.lamport, EXCLUDED.peer::text)`,
    [key, event.lamport, event.peer],
  );
  return (result.rowCount ?? 0) > 0;
}

// Runs a write that may hit a unique name (two peers naming two groups alike at the same time).
// On a clash it retries with the item's own short id added, which every peer computes the same.
async function withFreeName(
  client: PoolClient,
  id: string,
  name: string,
  write: (name: string) => Promise<unknown>,
): Promise<void> {
  await client.query("SAVEPOINT named");
  try {
    await write(name);
  } catch (error) {
    if (!isObject(error) || error.code !== UNIQUE_VIOLATION) throw error;
    await client.query("ROLLBACK TO SAVEPOINT named");
    await write(`${name} ~${id.slice(0, 4)}`);
  }
  await client.query("RELEASE SAVEPOINT named");
}

async function exists(client: PoolClient, table: "note_groups" | "paper_folders", id: unknown): Promise<string | null> {
  if (!isString(id)) return null;
  const found = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
  return (found.rowCount ?? 0) > 0 ? id : null;
}

async function applyNote(client: PoolClient, event: SyncEvent): Promise<void> {
  const found = await client.query<{ heads: string[] }>("SELECT heads FROM note_sync WHERE note_id = $1", [event.subject]);
  const heads = found.rows[0]?.heads;
  const continues = !heads || heads.every((head) => event.parents.includes(head));
  if (!continues) {
    // Made in parallel with what this peer has: kept as one more head until the review settles it.
    const next = [...heads.filter((head) => !event.parents.includes(head)), event.id];
    await client.query("UPDATE note_sync SET heads = $2 WHERE note_id = $1", [event.subject, next]);
    return;
  }
  await client.query(
    `INSERT INTO note_sync (note_id, heads) VALUES ($1, ARRAY[$2::uuid])
     ON CONFLICT (note_id) DO UPDATE SET heads = EXCLUDED.heads`,
    [event.subject, event.id],
  );
  if (event.kind === "note.deleted") {
    await client.query("DELETE FROM notes WHERE id = $1", [event.subject]);
    return;
  }
  const { body } = event;
  await client.query(
    `INSERT INTO notes (id, title, content, tags, language, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, tags = EXCLUDED.tags,
       language = EXCLUDED.language, updated_at = EXCLUDED.updated_at`,
    [
      event.subject,
      text(body.title),
      text(body.content),
      Array.isArray(body.tags) ? body.tags.filter(isString) : [],
      text(body.language),
      Number(body.createdAt ?? 0),
      Number(body.updatedAt ?? 0),
    ],
  );
}

async function applyGroup(client: PoolClient, event: SyncEvent): Promise<void> {
  if (!(await wins(client, `group:${event.subject}`, event))) return;
  const id = event.subject;
  if (event.kind === "group.deleted") {
    const found = await client.query<{ parent_id: string | null; section: string | null }>(
      "SELECT parent_id, section FROM note_groups WHERE id = $1",
      [id],
    );
    const group = found.rows[0];
    if (!group) return;
    // Subgroups this peer still has in it (made here meanwhile) move up a level, like a local delete.
    const children = await client.query<{ id: string; name: string }>("SELECT id, name FROM note_groups WHERE parent_id = $1", [id]);
    for (const child of children.rows) {
      await withFreeName(client, child.id, child.name, (name) =>
        client.query("UPDATE note_groups SET parent_id = $2, section = $3, name = $4 WHERE id = $1", [
          child.id,
          group.parent_id,
          group.parent_id === null ? (group.section ?? "notes") : null,
          name,
        ]),
      );
    }
    await client.query("DELETE FROM note_groups WHERE id = $1", [id]);
    return;
  }
  const { body } = event;
  const parentId = await exists(client, "note_groups", body.parentId);
  const section = parentId === null ? text(body.section, "notes") || "notes" : null;
  await withFreeName(client, id, text(body.name, "Untitled"), (name) =>
    client.query(
      `INSERT INTO note_groups (id, parent_id, section, name, created_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))
       ON CONFLICT (id) DO UPDATE SET parent_id = EXCLUDED.parent_id, section = EXCLUDED.section, name = EXCLUDED.name`,
      [id, parentId, section, name, orNull(body.createdAt, isString)],
    ),
  );
}

async function applyPlace(client: PoolClient, event: SyncEvent): Promise<void> {
  if (!(await wins(client, `place:${event.subject}`, event))) return;
  await client.query("UPDATE notes SET group_id = $2, position = $3 WHERE id = $1", [
    event.subject,
    await exists(client, "note_groups", event.body.groupId),
    orNull(event.body.position, isNumber),
  ]);
}

async function applyPaper(client: PoolClient, event: SyncEvent): Promise<void> {
  if (!(await wins(client, `paper:${event.subject}`, event))) return;
  if (event.kind === "paper.deleted") {
    await client.query("DELETE FROM papers WHERE id = $1", [event.subject]);
    return;
  }
  const { body } = event;
  await client.query(
    `INSERT INTO papers (id, title, authors, year, doi, file_name, byte_size, pages, sha256, folder_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, authors = EXCLUDED.authors, year = EXCLUDED.year,
       doi = EXCLUDED.doi, file_name = EXCLUDED.file_name, byte_size = EXCLUDED.byte_size, pages = EXCLUDED.pages,
       sha256 = EXCLUDED.sha256, folder_id = EXCLUDED.folder_id`,
    [
      event.subject,
      text(body.title, "Untitled"),
      text(body.authors),
      orNull(body.year, isNumber),
      text(body.doi),
      text(body.fileName),
      Number(body.byteSize ?? 0),
      orNull(body.pages, isNumber),
      text(body.sha256),
      await exists(client, "paper_folders", body.folderId),
      orNull(body.createdAt, isString),
    ],
  );
}

async function applyPaperFolder(client: PoolClient, event: SyncEvent): Promise<void> {
  if (!(await wins(client, `paper_folder:${event.subject}`, event))) return;
  if (event.kind === "paper_folder.deleted") {
    await client.query("DELETE FROM paper_folders WHERE id = $1", [event.subject]);
    return;
  }
  const createdAt = orNull(event.body.createdAt, isString);
  await withFreeName(client, event.subject, text(event.body.name, "Untitled"), (name) =>
    client.query(
      `INSERT INTO paper_folders (id, name, created_at) VALUES ($1, $2, COALESCE($3::timestamptz, now()))
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
      [event.subject, name, createdAt],
    ),
  );
}

async function applyOne(client: PoolClient, event: SyncEvent): Promise<void> {
  switch (event.kind) {
    case "note.created":
    case "note.edited":
    case "note.proposed":
    case "note.accepted":
    case "note.deleted":
      return applyNote(client, event);
    case "note.filed":
      return applyPlace(client, event);
    case "group.set":
    case "group.deleted":
      return applyGroup(client, event);
    case "paper.set":
    case "paper.deleted":
      return applyPaper(client, event);
    case "paper_folder.set":
    case "paper_folder.deleted":
      return applyPaperFolder(client, event);
    case "word.kept":
      await client.query("INSERT INTO kept_words (language, word) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
        text(event.body.language),
        text(event.body.word),
      ]);
      return;
    default:
      // Kinds a later part of the sync handles (reviews), or a newer peer's: kept in the log only.
      return;
  }
}

// Applies events from another peer: each one is stored once (repeats are ignored), the Lamport
// clock moves past it, and its change is applied. `replay` re-applies events already in the
// log, which rebuilds the shared data from the log alone (used to check the log is complete).
// Returns how many events were new.
export async function applyEvents(events: SyncEvent[], options: { replay?: boolean } = {}): Promise<number> {
  const ordered = [...events].sort((a, b) => a.lamport - b.lamport || a.peer.localeCompare(b.peer) || a.seq - b.seq);
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('argonaut.applying', 'on', true)");
    let added = 0;
    for (const event of ordered) {
      if (!options.replay) {
        await client.query(
          `INSERT INTO peers (id, name) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING`,
          [event.peer, `Peer ${event.peer.slice(0, 8)}`],
        );
        const stored = await client.query(
          `INSERT INTO events (id, peer, seq, lamport, kind, subject, parents, body, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
          [event.id, event.peer, event.seq, event.lamport, event.kind, event.subject, event.parents, event.body, event.at],
        );
        if ((stored.rowCount ?? 0) === 0) continue;
        await client.query("UPDATE sync_clock SET lamport = GREATEST(lamport, $1)", [event.lamport]);
      }
      await applyOne(client, event);
      added += 1;
    }
    return added;
  });
}
