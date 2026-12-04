import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import https from "node:https";
import type { TLSSocket } from "node:tls";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { createIdentity, fingerprintOf, type Identity } from "./certificate.js";
import { pool } from "./db.js";
import { HttpError, InputError } from "./errors.js";
import { applyEvents, eventsAfter, selfPeerId, type SyncEvent } from "./events.js";
import { isObject, isUuid } from "./input.js";

// The sync connector: peers talk to each other directly over the LAN, through HTTPS with mutual
// TLS. Each peer has its own key and self-signed certificate (certificate.ts); pairing with a
// one-time code pins each other's certificate fingerprint, and from then on a peer answers only
// connections that present a pinned certificate, and only talks to peers that present theirs.
//
// Pairing: peer A shows a code; on peer B you type A's address and the code. B connects, sees
// A's certificate, and sends HMAC(code, "join", A's fingerprint, B's fingerprint). A computes
// the same from the two certificates it sees; if they match, it pins B and answers with
// HMAC(code, "accept", …), which B checks before pinning A. Someone in the middle sees different
// certificates on each side, so their proofs never match, and the code itself is never sent.
//
// Syncing: every few seconds each peer asks every other for its heads (the last event number
// of every peer it knows), pulls what it's missing, page by page, from any peer that has it
// (so events travel through peers too), and applies them all in Lamport order (events.ts).
// Then it fetches the images and PDFs those events refer to but it doesn't have yet.

export interface SyncConfig {
  // The TLS port peers connect to; 0 turns the connector off.
  port: number;
  // How other peers reach this one, "192.168.1.20:8795"; told to peers at pairing and on every
  // request, so they follow a changed address.
  address: string;
  intervalMs: number;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
const CODE_LENGTH = 12; // 60 bits
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const PAGE = 500;
const REQUEST_MS = 15_000;
const BLOBS_PER_PASS = 20;

// --- identity and peers ------------------------------------------------------------------------
let identity: Identity | null = null;

export async function syncIdentity(): Promise<Identity> {
  if (identity) return identity;
  const found = await pool.query<{ private_key: string; certificate: string; fingerprint: string }>(
    "SELECT private_key, certificate, fingerprint FROM sync_identity",
  );
  if (!found.rows[0]) {
    const made = createIdentity(`Argonaut ${await selfPeerId()}`);
    await pool.query(
      "INSERT INTO sync_identity (private_key, certificate, fingerprint) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [made.key, made.cert, made.fingerprint],
    );
    return syncIdentity();
  }
  const row = found.rows[0];
  identity = { key: row.private_key, cert: row.certificate, fingerprint: row.fingerprint };
  return identity;
}

export interface Peer {
  id: string;
  name: string;
  self: boolean;
  address: string | null;
  fingerprint: string | null;
  forgotten: boolean;
  lastSeenAt: string | null;
  // The last sync attempt's problem, while there is one.
  problem: string | null;
}

interface PeerRow {
  id: string;
  name: string;
  is_self: boolean;
  address: string | null;
  cert_fingerprint: string | null;
  forgotten_at: Date | null;
  last_seen_at: Date | null;
}

const problems = new Map<string, string>();

export async function listPeers(): Promise<Peer[]> {
  await selfPeerId();
  const result = await pool.query<PeerRow>("SELECT * FROM peers ORDER BY is_self DESC, created_at");
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    self: row.is_self,
    address: row.address,
    fingerprint: row.cert_fingerprint,
    forgotten: row.forgotten_at !== null,
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    problem: problems.get(row.id) ?? null,
  }));
}

function readName(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.trim().length > 60) {
    throw new InputError("A peer's name is 1 to 60 characters");
  }
  return value.trim();
}

export async function renameSelf(value: unknown): Promise<void> {
  await selfPeerId();
  await pool.query("UPDATE peers SET name = $1 WHERE is_self", [readName(value)]);
}

// The peer stops counting: no more syncing with it, and (later) no vote in reviews. Its events
// stay in the log. Pairing again brings it back.
export async function forgetPeer(id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const result = await pool.query("UPDATE peers SET forgotten_at = now() WHERE id = $1 AND NOT is_self", [id]);
  problems.delete(id);
  return (result.rowCount ?? 0) > 0;
}

// --- pairing codes ---------------------------------------------------------------------------
let pending: { code: string; expires: number; tries: number } | null = null;

const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function startPairing(): { code: string; expiresAt: string } {
  const raw = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  const expires = Date.now() + CODE_MINUTES * 60_000;
  pending = { code: raw, expires, tries: 0 };
  return { code: raw.match(/.{4}/g)!.join("-"), expiresAt: new Date(expires).toISOString() };
}

export function pairingWaiting(): { expiresAt: string } | null {
  if (!pending || pending.expires < Date.now()) return null;
  return { expiresAt: new Date(pending.expires).toISOString() };
}

const proof = (code: string, label: "join" | "accept", serverFp: string, clientFp: string) =>
  createHmac("sha256", normaliseCode(code)).update(`${label}|${serverFp}|${clientFp}`).digest("hex");

const sameHex = (a: unknown, b: string) =>
  typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// --- the client side: one request to a peer ------------------------------------------------------
interface PeerAnswer {
  status: number;
  body: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

function parseAddress(address: string): { host: string; port: number } {
  const match = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(address.trim());
  if (!match) throw new InputError('An address is "host:port", like 192.168.1.20:8795');
  return { host: match[1]!, port: Number(match[2]) };
}

// Sends one request. `pin` is the fingerprint the peer's certificate must have; the connection is
// cut before anything is sent if it doesn't. When pairing there's no pin yet: `body` is then
// worked out from the certificate the peer showed.
async function peerRequest(
  config: SyncConfig,
  address: string,
  path: string,
  options: { method?: string; pin?: string; body?: (serverFp: string) => unknown },
): Promise<PeerAnswer & { serverFp: string }> {
  const own = await syncIdentity();
  const { host, port } = parseAddress(address);
  return new Promise((resolve, reject) => {
    let serverFp = "";
    const request = https.request(
      {
        host,
        port,
        path,
        method: options.method ?? "GET",
        key: own.key,
        cert: own.cert,
        rejectUnauthorized: false, // self-signed: trust comes from the pinned fingerprint instead
        minVersion: "TLSv1.3",
        agent: false,
        timeout: REQUEST_MS,
        headers: { "Content-Type": "application/json", "X-Argonaut-Address": config.address },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks), headers: response.headers, serverFp }),
        );
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error(`${address} didn't answer in time`)));
    request.on("error", reject);
    request.on("socket", (socket) => {
      socket.once("secureConnect", () => {
        const peerCert = (socket as TLSSocket).getPeerCertificate(true);
        serverFp = peerCert?.raw ? fingerprintOf(peerCert.raw) : "";
        if (options.pin && serverFp !== options.pin) {
          request.destroy(new Error(`${address} showed a different certificate than the one paired`));
          return;
        }
        request.end(options.body ? JSON.stringify(options.body(serverFp)) : undefined);
      });
    });
  });
}

const json = (answer: PeerAnswer): unknown => JSON.parse(answer.body.toString("utf8") || "null");

function expectOk(answer: PeerAnswer, what: string): void {
  if (answer.status >= 200 && answer.status < 300) return;
  let reason = "";
  try {
    const body = json(answer);
    if (isObject(body) && typeof body.error === "string") reason = `: ${body.error}`;
  } catch {
    // not JSON
  }
  throw new Error(`${what} failed (${answer.status})${reason}`);
}

// Pairs with the peer at `address`, which is showing `code`. Answers with the new peer.
export async function joinPeer(config: SyncConfig, addressValue: unknown, codeValue: unknown): Promise<Peer> {
  if (typeof addressValue !== "string" || typeof codeValue !== "string") throw new InputError('Send "address" and "code"');
  const address = addressValue.trim();
  parseAddress(address);
  const code = normaliseCode(codeValue);
  if (code.length !== CODE_LENGTH) throw new InputError(`The code has ${CODE_LENGTH} letters and digits`);
  const own = await syncIdentity();
  const self = (await listPeers()).find((peer) => peer.self)!;
  let answer;
  try {
    answer = await peerRequest(config, address, "/sync/pair", {
      method: "POST",
      body: (serverFp) => ({
        peer: self.id,
        name: self.name,
        address: config.address,
        proof: proof(code, "join", serverFp, own.fingerprint),
      }),
    });
  } catch (cause) {
    throw new HttpError(502, `Couldn't reach ${address}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (answer.status === 403 || answer.status === 410) throw new HttpError(403, "That code isn't right, or has expired");
  expectOk(answer, "Pairing");
  const body = json(answer);
  if (!isObject(body) || !isUuid(body.peer) || !sameHex(body.proof, proof(code, "accept", answer.serverFp, own.fingerprint))) {
    throw new HttpError(502, "The other peer couldn't prove it knows the code; nothing was paired");
  }
  await savePeer(body.peer, readName(body.name), address, answer.serverFp);
  return (await listPeers()).find((peer) => peer.id === body.peer)!;
}

async function savePeer(id: string, name: string, address: string | null, fingerprint: string): Promise<void> {
  await pool.query(
    `INSERT INTO peers (id, name, address, cert_fingerprint, last_seen_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, address = COALESCE(EXCLUDED.address, peers.address),
       cert_fingerprint = EXCLUDED.cert_fingerprint, forgotten_at = NULL, last_seen_at = now()
     WHERE NOT peers.is_self`,
    [id, name, address, fingerprint],
  );
}

// --- the server side: what peers may ask ----------------------------------------------------------
function clientFingerprint(req: Request): string {
  const cert = (req.socket as TLSSocket).getPeerCertificate?.(true);
  return cert?.raw ? fingerprintOf(cert.raw) : "";
}

const route =
  (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    void handler(req, res).catch(next);

export function createSyncApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));

  app.post(
    "/sync/pair",
    route(async (req, res) => {
      const clientFp = clientFingerprint(req);
      if (!pending || pending.expires < Date.now()) throw new HttpError(410, "No pairing code is waiting");
      const body = isObject(req.body) ? req.body : {};
      const own = await syncIdentity();
      if (!clientFp || !sameHex(body.proof, proof(pending.code, "join", own.fingerprint, clientFp))) {
        pending.tries += 1;
        if (pending.tries >= CODE_TRIES) pending = null;
        throw new HttpError(403, "That code isn't right");
      }
      if (!isUuid(body.peer)) throw new InputError('"peer" must be the peer id');
      const code = pending.code;
      pending = null;
      const address = typeof body.address === "string" && body.address.trim() !== "" ? body.address.trim().slice(0, 200) : null;
      await savePeer(body.peer, readName(body.name), address, clientFp);
      const self = (await listPeers()).find((peer) => peer.self)!;
      res.json({ peer: self.id, name: self.name, proof: proof(code, "accept", own.fingerprint, clientFp) });
    }),
  );

  // Everything else only for a paired peer, recognised by its pinned certificate.
  app.use((req, _res, next) => {
    const fingerprint = clientFingerprint(req);
    const address = req.headers["x-argonaut-address"];
    pool
      .query<{ id: string }>(
        `UPDATE peers SET last_seen_at = now(), address = COALESCE(NULLIF($2, ''), address)
         WHERE cert_fingerprint = $1 AND forgotten_at IS NULL AND NOT is_self RETURNING id`,
        [fingerprint, typeof address === "string" ? address.slice(0, 200) : ""],
      )
      .then((found) => next(fingerprint && found.rows[0] ? undefined : new HttpError(401, "Not a paired peer")), next);
  });

  app.get(
    "/sync/heads",
    route(async (_req, res) => {
      const heads = await pool.query<{ peer: string; seq: string }>("SELECT peer, max(seq) AS seq FROM events GROUP BY peer");
      res.json({ peer: await selfPeerId(), heads: heads.rows.map((row) => ({ peer: row.peer, seq: Number(row.seq) })) });
    }),
  );

  app.get(
    "/sync/events",
    route(async (req, res) => {
      const peer = String(req.query.peer ?? "");
      const after = Number(req.query.after ?? 0);
      if (!isUuid(peer) || !Number.isSafeInteger(after) || after < 0) throw new InputError("Send peer and after");
      res.json(await eventsAfter(peer, after, PAGE));
    }),
  );

  app.get(
    "/sync/attachments/:id",
    route(async (req, res) => {
      const id = req.params.id ?? "";
      if (!isUuid(id)) throw new HttpError(404, "No such image");
      const found = await pool.query<{ note_id: string | null; file_name: string; content_type: string; data: Buffer }>(
        "SELECT note_id, file_name, content_type, data FROM attachments WHERE id = $1",
        [id],
      );
      const row = found.rows[0];
      if (!row) throw new HttpError(404, "No such image");
      res.set({
        "Content-Type": row.content_type,
        "X-File-Name": encodeURIComponent(row.file_name),
        "X-Note-Id": row.note_id ?? "",
      });
      res.send(row.data);
    }),
  );

  app.get(
    "/sync/papers/:id/file",
    route(async (req, res) => {
      const id = req.params.id ?? "";
      if (!isUuid(id)) throw new HttpError(404, "No such paper");
      const found = await pool.query<{ data: Buffer }>("SELECT data FROM paper_files WHERE paper_id = $1", [id]);
      if (!found.rows[0]) throw new HttpError(404, "No such paper");
      res.type("application/pdf").send(found.rows[0].data);
    }),
  );

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error("sync:", error);
    res.status(status).json({ error: status === 500 ? "Something went wrong" : (error as Error).message });
  });
  return app;
}

export async function startSyncServer(config: SyncConfig): Promise<https.Server> {
  const own = await syncIdentity();
  const server = https.createServer(
    { key: own.key, cert: own.cert, requestCert: true, rejectUnauthorized: false, minVersion: "TLSv1.3" },
    createSyncApp(),
  );
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  return server;
}

// --- the worker: catching up with every peer -----------------------------------------------------
async function syncWith(config: SyncConfig, peer: Peer): Promise<number> {
  const pin = peer.fingerprint!;
  const address = peer.address!;
  const headsAnswer = await peerRequest(config, address, "/sync/heads", { pin });
  expectOk(headsAnswer, "Asking what it has");
  const theirs = json(headsAnswer);
  if (!isObject(theirs) || !Array.isArray(theirs.heads)) throw new Error("It answered something unexpected");
  const self = await selfPeerId();
  const mine = new Map(
    (await pool.query<{ peer: string; seq: string }>("SELECT peer, max(seq) AS seq FROM events GROUP BY peer")).rows.map(
      (row) => [row.peer, Number(row.seq)],
    ),
  );
  const collected: SyncEvent[] = [];
  for (const head of theirs.heads as { peer: string; seq: number }[]) {
    if (!isUuid(head.peer) || head.peer === self) continue;
    let after = mine.get(head.peer) ?? 0;
    while (after < head.seq) {
      const page = await peerRequest(config, address, `/sync/events?peer=${head.peer}&after=${after}`, { pin });
      expectOk(page, "Fetching events");
      const events = json(page) as SyncEvent[];
      if (!Array.isArray(events) || events.length === 0) break;
      collected.push(...events);
      after = events[events.length - 1]!.seq;
    }
  }
  const added = collected.length > 0 ? await applyEvents(collected) : 0;
  await pool.query("UPDATE peers SET last_seen_at = now() WHERE id = $1", [peer.id]);
  await fetchMissingFiles(config, address, pin);
  return added;
}

// Images that notes show and PDFs of papers that arrived without their bytes.
async function fetchMissingFiles(config: SyncConfig, address: string, pin: string): Promise<void> {
  const images = await pool.query<{ id: string }>(
    `SELECT DISTINCT m[1] AS id FROM notes, regexp_matches(content, '/api/attachments/([0-9a-f-]{36})', 'g') AS m
     WHERE NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id::text = m[1]) LIMIT $1`,
    [BLOBS_PER_PASS],
  );
  for (const { id } of images.rows) {
    const answer = await peerRequest(config, address, `/sync/attachments/${id}`, { pin });
    if (answer.status !== 200) continue;
    const noteId = String(answer.headers["x-note-id"] ?? "");
    await pool.query(
      `INSERT INTO attachments (id, note_id, file_name, content_type, byte_size, sha256, data)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
      [
        id,
        isUuid(noteId) ? noteId : null,
        decodeURIComponent(String(answer.headers["x-file-name"] ?? "")),
        String(answer.headers["content-type"] ?? "application/octet-stream"),
        answer.body.length,
        createHash("sha256").update(answer.body).digest("hex"),
        answer.body,
      ],
    );
  }
  const papers = await pool.query<{ id: string; sha256: string }>(
    "SELECT id, sha256 FROM papers p WHERE NOT EXISTS (SELECT 1 FROM paper_files f WHERE f.paper_id = p.id) LIMIT $1",
    [BLOBS_PER_PASS],
  );
  for (const paper of papers.rows) {
    const answer = await peerRequest(config, address, `/sync/papers/${paper.id}/file`, { pin });
    if (answer.status !== 200) continue;
    // Only the very file the paper's event describes.
    if (createHash("sha256").update(answer.body).digest("hex") !== paper.sha256) continue;
    await pool.query("INSERT INTO paper_files (paper_id, data) VALUES ($1, $2) ON CONFLICT DO NOTHING", [paper.id, answer.body]);
  }
}

// Syncs with every paired peer, one after another, every intervalMs. Returns a stop function.
export function startSyncWorker(config: SyncConfig): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const pass = async () => {
    const peers = (await listPeers().catch(() => [])).filter((peer) => !peer.self && !peer.forgotten && peer.address && peer.fingerprint);
    for (const peer of peers) {
      if (stopped) return;
      try {
        await syncWith(config, peer);
        problems.delete(peer.id);
      } catch (error) {
        problems.set(peer.id, error instanceof Error ? error.message : String(error));
      }
    }
  };
  const loop = () => {
    if (stopped) return;
    void pass().finally(() => {
      if (!stopped) timer = setTimeout(loop, config.intervalMs);
    });
  };
  loop();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
