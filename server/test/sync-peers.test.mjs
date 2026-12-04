// Decentralised sync, part 2: two peers on two databases, talking through the TLS connector.
// Peer A is this test's own app; peer B is a second API process, started here, with its own
// database, exactly as it would run on the other machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import https from "node:https";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { startApi } from "./harness.ts";

const DB = {
  host: process.env.TEST_PGHOST ?? "localhost",
  port: Number(process.env.TEST_PGPORT ?? 5433),
  user: process.env.TEST_PGUSER ?? "argonaut",
  password: process.env.TEST_PGPASSWORD ?? "argonaut",
};
const B_DATABASE = "argonaut_test_sync_peer_b";

const api = await startApi("sync_peer_a");
const sync = await import("../src/sync.ts");
const { createIdentity } = await import("../src/certificate.ts");

// Peer A's connector, in this process.
const configA = { port: 0, address: "", intervalMs: 150 };
let serverA = await sync.startSyncServer(configA);
configA.address = `127.0.0.1:${serverA.address().port}`;
let stopWorkerA = sync.startSyncWorker(configA);

// Peer B: its own database and its own API process.
const admin = new pg.Client({ ...DB, database: "postgres" });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${B_DATABASE} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${B_DATABASE}`);
const portB = 20000 + Math.floor(Math.random() * 20000);
const syncPortB = portB + 1;
const serverDir = fileURLToPath(new URL("..", import.meta.url));
const processB = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "src/index.ts"], {
  cwd: serverDir,
  env: {
    ...process.env,
    PGHOST: DB.host,
    PGPORT: String(DB.port),
    PGUSER: DB.user,
    PGPASSWORD: DB.password,
    PGDATABASE: B_DATABASE,
    PORT: String(portB),
    SYNC_PORT: String(syncPortB),
    SYNC_ADDRESS: `127.0.0.1:${syncPortB}`,
    SYNC_INTERVAL_MS: "150",
    SPELL_URL: "http://127.0.0.1:9",
    WHISPER_URL: "http://127.0.0.1:9",
    DEV_ORIGINS: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let logB = "";
processB.stdout.on("data", (chunk) => (logB += chunk));
processB.stderr.on("data", (chunk) => (logB += chunk));
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Peer B didn't start:\n${logB}`)), 30_000);
  const check = setInterval(() => {
    if (logB.includes("sync connector listening")) {
      clearTimeout(timer);
      clearInterval(check);
      resolve();
    }
  }, 100);
});
const baseB = `http://127.0.0.1:${portB}`;
const callB = (method, path, body) => api.call(method, path, body, { base: baseB });

// Both peers stop before the harness closes A's database.
async function stopPeers() {
  stopWorkerA();
  serverA.closeAllConnections();
  serverA.close();
  processB.kill();
  await new Promise((resolve) => processB.once("exit", resolve));
  await admin.query(`DROP DATABASE IF EXISTS ${B_DATABASE} WITH (FORCE)`);
  await admin.end();
}

async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}\n${logB.slice(-2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const note = (fields = {}) => ({
  title: "Shared note",
  content: "Written on A",
  tags: [],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...fields,
});

// A request to a sync port with a certificate of our choosing, as a stranger on the LAN would.
function stranger(address, path) {
  const identity = createIdentity("stranger");
  const [host, port] = address.split(":");
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, port, path, key: identity.key, cert: identity.cert, rejectUnauthorized: false, agent: false },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("sync: two peers pair with a code and keep each other up to date", async (t) => {
  const ok = (label) => t.diagnostic(label);

  let res = await api.call("POST", "/api/sync/pairing");
  assert.equal(res.status, 201);
  const { code } = res.data;
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  res = await callB("POST", "/api/sync/join", { address: configA.address, code: "AAAA-AAAA-AAAA" });
  assert.equal(res.status, 403);
  assert.equal((await api.call("GET", "/api/sync")).data.peers.length, 1, "nothing paired with a wrong code");
  ok("a wrong code pairs nothing");

  res = await callB("POST", "/api/sync/join", { address: configA.address, code: code.toLowerCase().replaceAll("-", " ") });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const peersOfA = (await api.call("GET", "/api/sync")).data.peers;
  const peersOfB = (await callB("GET", "/api/sync")).data.peers;
  assert.equal(peersOfA.length, 2);
  assert.equal(peersOfB.length, 2);
  const a = peersOfA.find((peer) => peer.self);
  const b = peersOfB.find((peer) => peer.self);
  assert.equal(peersOfB.find((peer) => !peer.self).id, a.id);
  assert.equal(peersOfA.find((peer) => !peer.self).id, b.id);
  assert.equal(peersOfA.find((peer) => !peer.self).address, `127.0.0.1:${syncPortB}`);
  res = await callB("POST", "/api/sync/join", { address: configA.address, code });
  assert.equal(res.status, 403, "a code works once");
  ok("the right code pairs both ways, once, and each side pins the other's certificate");

  assert.equal(await stranger(configA.address, "/sync/heads"), 401);
  assert.equal(await stranger(`127.0.0.1:${syncPortB}`, "/sync/events?peer=" + a.id + "&after=0"), 401);
  ok("a certificate that wasn't paired gets nothing");

  const group = (await api.call("POST", "/api/groups", { name: "Shared" })).data.group.id;
  const noteId = randomUUID();
  await api.call("PUT", `/api/notes/${noteId}`, { ...note(), groupId: group, position: 1 });
  const arrived = await until("the note on B", async () => (await callB("GET", "/api/notes")).data.find((n) => n.id === noteId));
  assert.equal(arrived.content, "Written on A");
  assert.equal(arrived.groupId, group);
  assert.ok((await callB("GET", "/api/groups")).data.some((g) => g.id === group && g.name === "Shared"));
  ok("a note and its folder made on A appear on B");

  res = await callB("PUT", `/api/notes/${noteId}`, note({ content: "Continued on B", updatedAt: 1_700_000_001_000, baseUpdatedAt: 1_700_000_000_000 }));
  assert.equal(res.status, 200);
  await until("B's edit on A", async () => (await api.call("GET", "/api/notes")).data.find((n) => n.id === noteId)?.content === "Continued on B");
  ok("an edit on B that continues A's version appears on A, no questions asked");

  const png = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8cfc0f01f0005000201" + "a5f2a7b60000000049454e44ae426082",
    "hex",
  );
  res = await api.call("POST", "/api/attachments", png, { headers: { "Content-Type": "image/png", "X-Note-Id": noteId } });
  assert.equal(res.status, 201);
  const image = res.data.id;
  await api.call("PUT", `/api/notes/${noteId}`, note({ content: `Continued on B\n\n![dot](/api/attachments/${image})`, updatedAt: 1_700_000_002_000, baseUpdatedAt: 1_700_000_001_000 }));
  const copy = await until("the image on B", async () => {
    const answer = await callB("GET", `/api/attachments/${image}`);
    return answer.status === 200 ? answer.data : null;
  });
  assert.deepEqual(Buffer.from(copy), png);
  ok("an image a note shows is fetched from the peer that has it");

  await Promise.all([
    api.call("PATCH", `/api/groups/${group}`, { name: "Named on A" }),
    callB("PATCH", `/api/groups/${group}`, { name: "Named on B" }),
  ]);
  const names = await until("the same folder name on both", async () => {
    const onA = (await api.call("GET", "/api/groups")).data.find((g) => g.id === group)?.name;
    const onB = (await callB("GET", "/api/groups")).data.find((g) => g.id === group)?.name;
    return onA === onB ? onA : null;
  });
  assert.ok(["Named on A", "Named on B"].includes(names));
  ok("renaming a folder on both at once ends with the same name on both");

  res = await api.call("DELETE", `/api/sync/peers/${b.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.data.peers.find((peer) => peer.id === b.id).forgotten, true);
  await until("B told it's no longer paired", async () => (await callB("GET", "/api/sync")).data.peers.find((peer) => peer.id === a.id)?.problem?.includes("401"));
  ok("a forgotten peer is refused from then on");
});

test("sync: parallel edits are reviewed by both peers until both accept the same merge", async (t) => {
  const ok = (label) => t.diagnostic(label);
  t.after(stopPeers);

  // B was forgotten by A at the end of the last test: pair again.
  const { code } = (await api.call("POST", "/api/sync/pairing")).data;
  assert.equal((await callB("POST", "/api/sync/join", { address: configA.address, code })).status, 200);

  const noteId = randomUUID();
  await api.call("PUT", `/api/notes/${noteId}`, note({ content: "one\ntwo\nthree" }));
  await until("the note on B", async () => (await callB("GET", "/api/notes")).data.some((n) => n.id === noteId));

  // A goes offline: B can't reach it and it doesn't reach B. Both edit the same note.
  stopWorkerA();
  serverA.closeAllConnections();
  serverA.close();
  await api.call("PUT", `/api/notes/${noteId}`, note({ content: "one\nTWO on A\nthree", updatedAt: 1_700_000_005_000, baseUpdatedAt: 1_700_000_000_000 }));
  await callB("PUT", `/api/notes/${noteId}`, note({ content: "one\ntwo\nthree, and B", updatedAt: 1_700_000_006_000, baseUpdatedAt: 1_700_000_000_000 }));

  // A comes back, on a new port; its first request tells B the new address.
  serverA = await sync.startSyncServer({ ...configA, port: 0 });
  configA.address = `127.0.0.1:${serverA.address().port}`;
  stopWorkerA = sync.startSyncWorker(configA);
  const clashA = await until("the clash on A", async () => (await api.call("GET", "/api/reviews")).data.find((r) => r.noteId === noteId));
  const clashB = await until("the clash on B", async () => (await callB("GET", "/api/reviews")).data.find((r) => r.noteId === noteId));
  assert.equal(clashA.state, "clash");
  assert.equal(clashB.state, "clash");
  assert.equal((await api.call("GET", "/api/notes")).data.find((n) => n.id === noteId).content, "one\nTWO on A\nthree", "nothing overwritten on A");
  assert.equal((await callB("GET", "/api/notes")).data.find((n) => n.id === noteId).content, "one\ntwo\nthree, and B", "nor on B");
  let detail = (await api.call("GET", `/api/reviews/${noteId}`)).data;
  assert.equal(detail.base.content, "one\ntwo\nthree");
  assert.equal(detail.mine.content, "one\nTWO on A\nthree");
  assert.equal(detail.theirs.content, "one\ntwo\nthree, and B");
  ok("a peer that was offline sees the clash when it's back; both peers keep their own text and get base, mine and theirs");

  let res = await api.call("POST", `/api/reviews/${noteId}/propose`, { ...note({ content: "one\nTWO on A\nthree, and B" }) });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.review.state, "waiting");
  const onB = await until("A's proposal on B", async () => (await callB("GET", "/api/reviews")).data.find((r) => r.noteId === noteId && r.state === "proposal"));
  assert.equal(onB.round, 1);
  detail = (await callB("GET", `/api/reviews/${noteId}`)).data;
  assert.equal(detail.theirs.content, "one\nTWO on A\nthree, and B");
  assert.equal(detail.mine.content, "one\ntwo\nthree, and B");
  ok("a confirmed merge becomes a proposal: B reviews it, A waits for B");

  res = await callB("POST", `/api/reviews/${noteId}/propose`, { ...note({ content: "one\nTWO on A\nthree, and B!" }) });
  assert.equal(res.status, 200);
  const round2 = await until("B's changed proposal on A", async () => (await api.call("GET", "/api/reviews")).data.find((r) => r.noteId === noteId && r.state === "proposal"));
  assert.equal(round2.round, 2);
  ok("B changing the merge is a new proposal, round 2, which A now reviews");

  detail = (await api.call("GET", `/api/reviews/${noteId}`)).data;
  res = await api.call("POST", `/api/reviews/${noteId}/accept`, { proposal: detail.proposal.id });
  assert.equal(res.status, 200);
  assert.equal(res.data.review, null);
  await until("settled on B", async () => !(await callB("GET", "/api/reviews")).data.some((r) => r.noteId === noteId));
  const final = "one\nTWO on A\nthree, and B!";
  assert.equal((await api.call("GET", "/api/notes")).data.find((n) => n.id === noteId).content, final);
  await until("the same text on B", async () => (await callB("GET", "/api/notes")).data.find((n) => n.id === noteId).content === final);
  res = await api.call("POST", `/api/reviews/${noteId}/accept`, { proposal: detail.proposal.id });
  assert.equal(res.status, 409, "accepting twice, or an outdated proposal, is refused");
  ok("when every competitor accepts the same proposal as it is, the note is settled with the same text on both");
});
