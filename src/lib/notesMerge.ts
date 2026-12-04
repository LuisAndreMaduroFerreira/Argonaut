import type { Note } from "../types";

export interface NotesCache {
  notes: Note[];
  // updatedAt of the copy last known to be in the database, per note id.
  saved: Record<string, number>;
}

const sameText = (a: Note, b: Note) =>
  a.title === b.title && a.content === b.content && a.language === b.language && a.tags.join("\n") === b.tags.join("\n");

// The server's list, brought into what this window holds. That happens when the window
// opens, and whenever any window (on this PC or another machine) changes a note, so it must
// never cost work that isn't saved yet:
// - a new note never saved stays;
// - a note with unsaved edits keeps them, and keeps the saved version they were made on;
// - the note being written (`hold`) keeps its text too, so nothing changes under the cursor;
// - everything else takes the server's copy, so edits made elsewhere show up here.
// A kept note whose stored copy has moved on is `incoming`: the merge review offers it.
// Where a note is filed is stored the moment it changes, so the server has the last word on it.
export function mergeWithServer(
  cache: NotesCache,
  remote: Note[],
  hold: string | null = null,
): NotesCache & { incoming: Record<string, Note> } {
  const localById = new Map(cache.notes.map((note) => [note.id, note]));
  const remoteIds = new Set(remote.map((note) => note.id));

  // A note that was saved before but is gone now was deleted from another window.
  const unsaved = cache.notes.filter((note) => !remoteIds.has(note.id) && cache.saved[note.id] === undefined);

  const saved: Record<string, number> = {};
  const incoming: Record<string, Note> = {};
  const synced = remote.map((server) => {
    const local = localById.get(server.id);
    const base = cache.saved[server.id];
    // Edited since its last save, or (in a copy cached before saves were tracked) newer than
    // the server's.
    const edited =
      local !== undefined && ((base !== undefined && local.updatedAt !== base) || local.updatedAt > server.updatedAt);
    // Only a different text is held: a peer accepting the same text just moves the edit time on.
    const held =
      local !== undefined && server.id === hold && base !== undefined && server.updatedAt !== base && !sameText(local, server);
    if (local && (edited || held)) {
      if (base !== undefined) saved[server.id] = base;
      if (base !== undefined && server.updatedAt !== base) incoming[server.id] = server;
      return { ...local, groupId: server.groupId, position: server.position };
    }
    saved[server.id] = server.updatedAt;
    return server;
  });

  return { notes: [...unsaved, ...synced], saved, incoming };
}
