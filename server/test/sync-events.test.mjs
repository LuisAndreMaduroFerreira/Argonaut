// Decentralised sync, part 1: the event log. Every change to shared data becomes this peer's
// event (database triggers), the log alone rebuilds the shared data, and events from another
// peer are applied by the agreed rules.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { startApi } from "./harness.ts";

const api = await startApi("sync_events");
const { call, sql } = api;
// The same modules the app uses, loaded once the harness has pointed them at the test database.
const events = await import("../src/events.ts");

const SHARED_TABLES = {
  notes: "SELECT id, title, content, tags, language, group_id, position, created_at, updated_at FROM notes ORDER BY id",
  note_groups: "SELECT id, parent_id, section, name FROM note_groups ORDER BY id",
  paper_folders: "SELECT id, name FROM paper_folders ORDER BY id",
  papers: "SELECT id, title, authors, year, doi, file_name, byte_size, pages, sha256, folder_id FROM papers ORDER BY id",
  kept_words: "SELECT language, word FROM kept_words ORDER BY language, word",
};
const snapshot = async () => {
  const state = {};
  for (const [table, query] of Object.entries(SHARED_TABLES)) state[table] = await sql(query);
  return state;
};
const kinds = async (subject) => (await sql(`SELECT kind FROM events WHERE subject = '${subject}' ORDER BY seq`)).split("\n").filter(Boolean);

const note = (id, fields = {}) => ({
  title: "A note",
  content: "Some text",
  tags: [],
  language: "",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...fields,
});

test("sync: every change to shared data is an event, and the log rebuilds the data", async (t) => {
  const ok = (label) => t.diagnostic(label);

  const self = await events.selfPeerId();
  assert.match(self, /^[0-9a-f-]{36}$/);
  assert.equal(await sql("SELECT name, is_self FROM peers"), "This PC|t");
  ok("the migration made this installation a peer");

  let res = await call("POST", "/api/groups", { name: "French" });
  const french = res.data.group.id;
  res = await call("POST", "/api/groups", { name: "Verbs", parentId: french });
  const verbs = res.data.group.id;
  const noteId = randomUUID();
  res = await call("PUT", `/api/notes/${noteId}`, { ...note(noteId), groupId: verbs, position: 1 });
  assert.equal(res.status, 200);
  assert.deepEqual(await kinds(noteId), ["note.created", "note.filed"]);
  await call("PUT", `/api/notes/${noteId}`, note(noteId, { content: "Edited", updatedAt: 1_700_000_000_500, baseUpdatedAt: 1_700_000_000_000 }));
  await call("PUT", `/api/notes/${noteId}`, note(noteId, { content: "Edited", updatedAt: 1_700_000_000_900, baseUpdatedAt: 1_700_000_000_500 }));
  assert.deepEqual(await kinds(noteId), ["note.created", "note.filed", "note.edited", "note.edited"]);
  const [created, first, edited] = (await sql(`SELECT id FROM events WHERE subject = '${noteId}' AND kind <> 'note.filed' ORDER BY seq`)).split("\n");
  assert.equal(await sql(`SELECT parents[1] FROM events WHERE id = '${first}'`), created);
  assert.equal(await sql(`SELECT parents[1] FROM events WHERE id = '${edited}'`), first, "an edit builds on the note's head");
  assert.equal(await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${noteId}'`), edited);
  ok("writing a note is note.created then note.edited, each building on the last; its place is note.filed");

  await call("PUT", `/api/notes/${noteId}/group`, { groupId: french });
  await call("PATCH", `/api/groups/${verbs}`, { name: "Verbes" });
  await call("DELETE", `/api/groups/${french}`);
  // The delete first renames the group out of its children's way, then removes it.
  assert.deepEqual((await kinds(french)).slice(-1), ["group.deleted"]);
  assert.equal(await sql(`SELECT parent_id IS NULL, section FROM note_groups WHERE id = '${verbs}'`), "t|notes");
  assert.deepEqual((await kinds(verbs)).slice(-1), ["group.set"], "the subgroup moved up with the delete: recorded too");
  ok("folder changes, and what a group delete moves, are recorded");

  res = await call("POST", "/api/paper-folders", { name: "Linguistics" });
  const folder = res.data.folder.id;
  const paper = randomUUID();
  await sql(`INSERT INTO papers (id, title, byte_size, sha256, folder_id) VALUES ('${paper}', 'On verbs', 10, 'abc', '${folder}')`);
  await call("POST", "/api/spelling/keep", { word: "Argonaut", language: "en" });
  assert.deepEqual(await kinds(paper), ["paper.set"]);
  assert.deepEqual(await kinds("en:Argonaut"), ["word.kept"]);
  ok("papers, their folders and kept spellings are recorded too");

  assert.equal(await sql("SELECT count(*) FROM events WHERE kind LIKE 'test%' OR kind LIKE 'task%'"), "0");
  await call("POST", "/api/tests/import", { title: "Local only", questions: [{ question: "1+1", answer: "2" }] });
  assert.equal(await sql("SELECT count(*) FROM events WHERE kind NOT SIMILAR TO '(note|group|paper|paper_folder|word)\\.%'"), "0");
  ok("tests and tasks are never shared, so they make no events");

  const before = await snapshot();
  await sql("TRUNCATE notes, note_groups, papers, paper_folders, kept_words, note_sync, sync_lww CASCADE");
  await events.applyEvents(await events.allEvents(), { replay: true });
  assert.deepEqual(await snapshot(), before);
  assert.equal(await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${noteId}'`), edited);
  ok("replaying the log alone rebuilds exactly the same shared data");
});

test("sync: events from another peer follow the agreed rules", async (t) => {
  const ok = (label) => t.diagnostic(label);
  const other = randomUUID();
  let seq = 0;
  const lamport = async () => Number(await sql("SELECT lamport FROM sync_clock"));
  const from = (kind, subject, body, extra = {}) => ({
    id: randomUUID(),
    peer: other,
    seq: (seq += 1),
    lamport: 0,
    kind,
    subject,
    parents: [],
    body,
    at: new Date().toISOString(),
    ...extra,
  });

  const noteId = randomUUID();
  await call("PUT", `/api/notes/${noteId}`, note(noteId, { content: "Mine" }));
  const head = await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${noteId}'`);
  const eventsBefore = Number(await sql("SELECT count(*) FROM events"));

  const continuing = from("note.edited", noteId, note(noteId, { content: "From Ubuntu", updatedAt: 1_700_000_001_000 }), {
    parents: [head],
    lamport: (await lamport()) + 5,
  });
  assert.equal(await events.applyEvents([continuing]), 1);
  assert.equal(await sql(`SELECT content FROM notes WHERE id = '${noteId}'`), "From Ubuntu");
  assert.equal(await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${noteId}'`), continuing.id);
  assert.equal(Number(await sql("SELECT count(*) FROM events")), eventsBefore + 1, "applied, not re-recorded as this peer's own");
  assert.ok((await lamport()) >= continuing.lamport, "the Lamport clock moves past what it has seen");
  ok("an edit that continues this peer's version is applied silently");

  assert.equal(await events.applyEvents([continuing]), 0);
  ok("an event that arrives twice is applied once");

  await call("PUT", `/api/notes/${noteId}`, note(noteId, { content: "Mine again", updatedAt: 1_700_000_002_000 }));
  const mine = await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${noteId}'`);
  const parallel = from("note.edited", noteId, note(noteId, { content: "Theirs, in parallel" }), {
    parents: [continuing.id],
    lamport: (await lamport()) + 1,
  });
  await events.applyEvents([parallel]);
  assert.equal(await sql(`SELECT content FROM notes WHERE id = '${noteId}'`), "Mine again", "nothing overwritten");
  assert.equal(await sql(`SELECT array_length(heads, 1) FROM note_sync WHERE note_id = '${noteId}'`), "2");
  assert.equal(await sql(`SELECT '${mine}' = ANY(heads) AND '${parallel.id}' = ANY(heads) FROM note_sync WHERE note_id = '${noteId}'`), "t");
  ok("an edit made in parallel is kept as a second head for review, and changes nothing yet");

  const group = randomUUID();
  const newer = from("group.set", group, { parentId: null, section: "notes", name: "Newer name" }, { lamport: 1000 });
  const older = from("group.set", group, { parentId: null, section: "notes", name: "Older name" }, { lamport: 900 });
  await events.applyEvents([newer]);
  await events.applyEvents([older]);
  assert.equal(await sql(`SELECT name FROM note_groups WHERE id = '${group}'`), "Newer name");
  ok("folders: the latest change wins, whatever order it arrives in");

  await call("POST", "/api/groups", { name: "Clash" });
  const twin = randomUUID();
  await events.applyEvents([from("group.set", twin, { parentId: null, section: "notes", name: "Clash" }, { lamport: 2000 })]);
  assert.equal(await sql(`SELECT name FROM note_groups WHERE id = '${twin}'`), `Clash ~${twin.slice(0, 4)}`);
  ok("two peers naming two groups alike: the incoming one gets its short id added, the same on every peer");

  await events.applyEvents([from("note.filed", noteId, { groupId: group, position: 3 }, { lamport: 3000 })]);
  assert.equal(await sql(`SELECT group_id, position FROM notes WHERE id = '${noteId}'`), `${group}|3`);
  await events.applyEvents([from("group.deleted", group, {}, { lamport: 3001 })]);
  assert.equal(await sql(`SELECT group_id IS NULL FROM notes WHERE id = '${noteId}'`), "t");
  ok("moves and deletes from another peer are always accepted");

  const quiet = randomUUID();
  await call("PUT", `/api/notes/${quiet}`, note(quiet, { content: "Untouched here" }));
  const quietHead = await sql(`SELECT heads[1] FROM note_sync WHERE note_id = '${quiet}'`);
  const third = randomUUID();
  const proposal = from("note.proposed", quiet, { ...note(quiet, { content: "Merged elsewhere" }), competitors: [other, third], round: 1 }, {
    parents: [quietHead],
    lamport: 5000,
  });
  await events.applyEvents([proposal]);
  assert.equal(await sql(`SELECT content FROM notes WHERE id = '${quiet}'`), "Merged elsewhere");
  const reviews = (await call("GET", "/api/reviews")).data.filter((review) => review.noteId === quiet);
  assert.deepEqual(reviews.map((review) => review.state), ["waiting"], "nothing for this peer to review, only others to wait on");
  ok("a peer that didn't edit the note takes a merge as it comes, without being asked");

  await events.applyEvents([from("word.kept", "pt:Argonauta", { language: "pt", word: "Argonauta" })]);
  assert.equal(await sql("SELECT count(*) FROM kept_words WHERE word = 'Argonauta'"), "1");
  assert.equal(await sql(`SELECT name FROM peers WHERE id = '${other}'`), `Peer ${other.slice(0, 8)}`);
  ok("kept spellings are added; a peer first seen through its events is remembered");
});
