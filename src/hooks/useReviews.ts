import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Note } from "../types";
import { errorMessage } from "../lib/api";
import { onChange } from "../lib/liveUpdates";
import {
  acceptMerge,
  fetchReview,
  fetchReviews,
  fetchVersionAt,
  proposeMerge,
  type NoteVersion,
  type ReviewState,
} from "../lib/reviewsApi";
import type { IncomingChoice } from "./useNotes";

// The merge reviews this window offers (documentation/decentralised-sync-plan.md, section 5):
// - between peers: notes edited here and on another peer at once, and merges to accept or
//   change (from the server, only in the Argonaut window, which is a peer);
// - in this window: a newer stored copy of a note kept here, because it has unsaved edits or is
//   the note being written.

export interface ReviewItem {
  noteId: string;
  title: string;
  from: string;
  source: "peers" | "window";
}

// What the dialog shows for one review.
export interface OpenReview {
  item: ReviewItem;
  base: NoteVersion | null;
  mine: NoteVersion;
  theirs: NoteVersion;
  round: number | null;
  // A merge by another peer, which can be accepted as it is.
  proposal: string | null;
}

interface ReviewsInput {
  // Only the Argonaut window is a peer; the browser version reviews its own clashing saves.
  peer: boolean;
  notes: Note[];
  incoming: Record<string, Note>;
  savedAt: (id: string) => number | undefined;
  adopt: (note: Note) => void;
  resolveIncoming: (noteId: string, choice: IncomingChoice) => Promise<void>;
  setUnderReview: (ids: ReadonlySet<string>) => void;
  onError: (title: string, message: string) => void;
}

const versionOf = (note: Note): NoteVersion => ({
  title: note.title,
  content: note.content,
  tags: note.tags,
  language: note.language,
});

export function useReviews({ peer, notes, incoming, savedAt, adopt, resolveIncoming, setUnderReview, onError }: ReviewsInput) {
  const [reviews, setReviews] = useState<ReviewState[]>([]);
  const [open, setOpen] = useState<OpenReview | null>(null);
  const [busy, setBusy] = useState(false);
  const notesRef = useRef(notes);
  notesRef.current = notes;

  const reload = useCallback(async () => {
    if (!peer) return;
    setReviews(await fetchReviews());
  }, [peer]);

  useEffect(() => {
    if (!peer) return;
    void reload().catch(() => undefined);
    return onChange(["events", "notes"], () => void reload().catch(() => undefined));
  }, [peer, reload]);

  useEffect(() => {
    setUnderReview(new Set(reviews.map((review) => review.noteId)));
  }, [reviews, setUnderReview]);

  // One pop-up per note: a review between peers covers what this window holds of it.
  const items = useMemo<ReviewItem[]>(() => {
    const list: ReviewItem[] = reviews.flatMap((review) =>
      review.state === "waiting" ? [] : [{ noteId: review.noteId, title: review.title, from: review.from.join(", "), source: "peers" as const }],
    );
    for (const [noteId, theirs] of Object.entries(incoming)) {
      if (list.some((item) => item.noteId === noteId)) continue;
      list.push({ noteId, title: theirs.title, from: "elsewhere", source: "window" });
    }
    return list;
  }, [reviews, incoming]);

  // "In review" and "waiting for …", for the sidebar.
  const badges = useMemo(() => {
    const map = new Map<string, string>();
    for (const review of reviews) {
      map.set(review.noteId, review.state === "waiting" ? `waiting for ${review.waitingFor.join(", ")}` : "in review");
    }
    for (const noteId of Object.keys(incoming)) if (!map.has(noteId)) map.set(noteId, "incoming");
    return map;
  }, [reviews, incoming]);

  const show = useCallback(
    async (item: ReviewItem) => {
      try {
        if (item.source === "peers") {
          const detail = await fetchReview(item.noteId);
          const local = notesRef.current.find((note) => note.id === item.noteId);
          const mine = detail.mine ?? (local ? versionOf(local) : null);
          if (!detail.review || !detail.theirs || !mine) {
            await reload();
            return;
          }
          setOpen({
            item: { ...item, from: detail.theirsFrom || item.from },
            base: detail.base,
            mine,
            theirs: detail.theirs,
            round: detail.proposal?.round ?? null,
            proposal: detail.proposal?.id ?? null,
          });
          return;
        }
        const theirs = incoming[item.noteId];
        const local = notesRef.current.find((note) => note.id === item.noteId);
        if (!theirs || !local) return;
        const at = savedAt(item.noteId);
        // With no edits here, this window's text is the version both started from.
        const base = at === local.updatedAt ? versionOf(local) : at === undefined ? null : await fetchVersionAt(item.noteId, at);
        setOpen({ item, base, mine: versionOf(local), theirs: versionOf(theirs), round: null, proposal: null });
      } catch (cause) {
        onError("Couldn't open the review", errorMessage(cause));
      }
    },
    [incoming, savedAt, reload, onError],
  );

  // A peer that was off finds its reviews waiting: the first one opens by itself, once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || open) return;
    const first = items.find((item) => item.source === "peers");
    if (!first) return;
    opened.current = true;
    void show(first);
  }, [items, open, show]);

  const finish = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      try {
        await work();
        setOpen(null);
        await reload().catch(() => undefined);
      } catch (cause) {
        onError("The review wasn't saved", errorMessage(cause));
        // A newer merge may have arrived meanwhile: show that one.
        await reload().catch(() => undefined);
      } finally {
        setBusy(false);
      }
    },
    [reload, onError],
  );

  const stored = (noteId: string, version: NoteVersion, updatedAt: number) => {
    const local = notesRef.current.find((note) => note.id === noteId);
    if (local) adopt({ ...local, ...version, updatedAt });
  };

  // "Accept as is": a vote for another peer's merge, or the incoming text taking over.
  const acceptAsIs = () => {
    if (!open) return;
    const { item, theirs, proposal } = open;
    void finish(async () => {
      if (item.source === "window") return resolveIncoming(item.noteId, { take: "theirs" });
      const { updatedAt } = proposal ? await acceptMerge(item.noteId, proposal) : await proposeMerge(item.noteId, theirs);
      stored(item.noteId, theirs, updatedAt);
    });
  };

  // "Confirm merge": a proposal every peer that edited the note reviews.
  const confirmMerge = (version: NoteVersion) => {
    if (!open) return;
    const { item } = open;
    void finish(async () => {
      if (item.source === "window") return resolveIncoming(item.noteId, { merge: version });
      const { updatedAt } = await proposeMerge(item.noteId, version);
      stored(item.noteId, version, updatedAt);
    });
  };

  return { items, badges, open, busy, show, later: () => setOpen(null), acceptAsIs, confirmMerge };
}
