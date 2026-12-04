import { test } from "node:test";
import assert from "node:assert/strict";
import type { Note } from "../types";
import { mergeWithServer } from "./notesMerge";

function note(id: string, updatedAt: number, content = id, groupId: string | null = null): Note {
  return { id, title: id, content, tags: [], language: "", groupId, position: 1, createdAt: 1, updatedAt };
}

test("an edit saved on the other machine replaces this window's saved copy", () => {
  const merged = mergeWithServer({ notes: [note("a", 10, "old")], saved: { a: 10 } }, [note("a", 20, "new")]);
  assert.equal(merged.notes[0]!.content, "new");
  assert.equal(merged.saved.a, 20);
});

test("unsaved edits here survive an edit on the other machine, and keep the version they were made on", () => {
  const merged = mergeWithServer({ notes: [note("a", 15, "typing here")], saved: { a: 10 } }, [note("a", 20, "edited there")]);
  assert.equal(merged.notes[0]!.content, "typing here");
  assert.equal(merged.saved.a, 10, "the version the edits were made on");
  assert.equal(merged.incoming.a?.content, "edited there", "offered for review");
});

test("unsaved edits newer than the server's copy stay, even in a cache from before saves were tracked", () => {
  const merged = mergeWithServer({ notes: [note("a", 30, "mine")], saved: {} }, [note("a", 20, "server")]);
  assert.equal(merged.notes[0]!.content, "mine");
  assert.equal(merged.saved.a, undefined);
});

test("moving a note elsewhere is taken even while it has unsaved edits", () => {
  const merged = mergeWithServer({ notes: [note("a", 15, "typing", null)], saved: { a: 10 } }, [note("a", 10, "a", "g1")]);
  assert.equal(merged.notes[0]!.content, "typing");
  assert.equal(merged.notes[0]!.groupId, "g1");
});

test("a new note never saved stays; a saved note gone from the server was deleted elsewhere", () => {
  const merged = mergeWithServer(
    { notes: [note("new", 5), note("deleted", 5)], saved: { deleted: 5 } },
    [note("kept", 7)],
  );
  assert.deepEqual(merged.notes.map((entry) => entry.id), ["new", "kept"]);
});

test("the note being written keeps its text while a newer copy waits for review", () => {
  const cache = { notes: [note("a", 10, "as opened"), note("b", 10, "other")], saved: { a: 10, b: 10 } };
  const remote = [note("a", 20, "changed there"), note("b", 20, "changed too")];
  const merged = mergeWithServer(cache, remote, "a");
  assert.equal(merged.notes.find((entry) => entry.id === "a")!.content, "as opened");
  assert.equal(merged.incoming.a?.content, "changed there");
  assert.equal(merged.notes.find((entry) => entry.id === "b")!.content, "changed too", "an open note not in front just updates");
  assert.deepEqual(Object.keys(merged.incoming), ["a"]);
  assert.deepEqual(mergeWithServer(cache, [note("a", 10, "as opened")], "a").incoming, {}, "nothing new: nothing to review");
  const accepted = mergeWithServer(cache, [note("a", 30, "as opened")], "a");
  assert.deepEqual(accepted.incoming, {}, "the same text at a later time: taken, not reviewed");
  assert.equal(accepted.saved.a, 30);
});
