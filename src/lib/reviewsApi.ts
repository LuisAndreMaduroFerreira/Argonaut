import { apiFetch } from "./api";

// Reviews of notes edited on several peers at once, and the peers themselves
// (documentation/decentralised-sync-plan.md; server/src/review.ts and sync.ts).

export interface NoteVersion {
  title: string;
  content: string;
  tags: string[];
  language: string;
}

export type ReviewState =
  // Parallel edits here and elsewhere: this peer reviews them.
  | { state: "clash"; noteId: string; title: string; from: string[] }
  // Another peer's merge, waiting for this peer to accept it or change it.
  | { state: "proposal"; noteId: string; title: string; from: string[]; round: number }
  // This peer has accepted; others haven't yet.
  | { state: "waiting"; noteId: string; title: string; waitingFor: string[]; round: number };

export interface ReviewDetail {
  review: ReviewState | null;
  base: NoteVersion | null;
  mine: NoteVersion | null;
  theirs: NoteVersion | null;
  theirsFrom: string;
  proposal: { id: string; round: number } | null;
}

export const fetchReviews = () => apiFetch<ReviewState[]>("/api/reviews");

export const fetchReview = (noteId: string) => apiFetch<ReviewDetail>(`/api/reviews/${noteId}`);

// The note as saved at `at` (its updatedAt), or null if the log doesn't have it.
export const fetchVersionAt = (noteId: string, at: number) =>
  apiFetch<{ version: NoteVersion | null }>(`/api/reviews/${noteId}/version?at=${at}`).then((answer) => answer.version);

// A merge every peer that edited the note then reviews. `baseUpdatedAt`: the saved version the
// merge started from, when it settles a save that clashed. Answers the note's new updatedAt.
export const proposeMerge = (noteId: string, version: NoteVersion, baseUpdatedAt?: number) =>
  apiFetch<ReviewDetail & { updatedAt: number }>(`/api/reviews/${noteId}/propose`, {
    method: "POST",
    body: JSON.stringify({ ...version, baseUpdatedAt }),
  });

export const acceptMerge = (noteId: string, proposal: string) =>
  apiFetch<ReviewDetail & { updatedAt: number }>(`/api/reviews/${noteId}/accept`, {
    method: "POST",
    body: JSON.stringify({ proposal }),
  });

export interface Peer {
  id: string;
  name: string;
  self: boolean;
  address: string | null;
  fingerprint: string | null;
  forgotten: boolean;
  lastSeenAt: string | null;
  problem: string | null;
}

export interface PeersState {
  // Where other peers reach this one (SYNC_ADDRESS), if set.
  address: string;
  // Whether this installation listens for peers at all.
  connector: boolean;
  peers: Peer[];
  pairing: { expiresAt: string } | null;
}

export const fetchPeers = () => apiFetch<PeersState>("/api/sync");

export const startPairing = () => apiFetch<{ code: string; expiresAt: string }>("/api/sync/pairing", { method: "POST" });

export const joinPeer = (address: string, code: string) =>
  apiFetch<PeersState>("/api/sync/join", { method: "POST", body: JSON.stringify({ address, code }) });

export const renameThisPeer = (name: string) =>
  apiFetch<PeersState>("/api/sync/self", { method: "PATCH", body: JSON.stringify({ name }) });

export const forgetPeer = (id: string) => apiFetch<PeersState>(`/api/sync/peers/${id}`, { method: "DELETE" });
