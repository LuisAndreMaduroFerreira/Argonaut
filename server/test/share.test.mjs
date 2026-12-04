// Sharing with a second machine: live updates for every open window, and the sign-in that
// requests arriving through Tailscale Serve must carry.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { test } from "node:test";
import { startApi } from "./harness.ts";

const PASSWORD = "correct horse battery staple";
const HOST = "windows-pc.example-tailnet.ts.net";
const api = await startApi("share");
const shared = await api.another({ shareHosts: [HOST] });

// One window's stream of change events, read until `count` have come or `ms` pass.
async function listen(base, headers = {}) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { headers, signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  return {
    response,
    async next(ms = 3000) {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop();
        for (const block of blocks) {
          const data = block.split("\n").find((line) => line.startsWith("data: "));
          // Every change to shared data also records a sync event, announced as "events"; these
          // tests follow the tables themselves.
          const message = data ? JSON.parse(data.slice(6)) : null;
          if (message && message.table !== "events") events.push(message);
        }
        if (events.length > 0) return events.shift();
        const chunk = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), deadline - Date.now())),
        ]);
        if (chunk.timeout || chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return null;
    },
    close: () => controller.abort(),
  };
}

function saveNote(title, base) {
  const now = Date.now();
  const note = { id: randomUUID(), title, content: "", tags: [], language: "", createdAt: now, updatedAt: now };
  return api.call("PUT", `/api/notes/${note.id}`, note, { base });
}

// Raw HTTP, because fetch won't send a Host header of our choosing.
function get(base, path, headers) {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    request(url, { headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res));
    })
      .on("error", reject)
      .end();
  });
}

test("live updates: every open window hears about each change", async (t) => {
  const ok = (label) => t.diagnostic(label);
  const first = await listen(api.base);
  const second = await listen(api.base);
  t.after(() => {
    first.close();
    second.close();
  });
  assert.equal(first.response.status, 200);
  assert.match(first.response.headers.get("content-type"), /text\/event-stream/);

  assert.equal((await saveNote("Seen everywhere")).status, 200);
  assert.deepEqual(await first.next(), { table: "notes" });
  assert.deepEqual(await second.next(), { table: "notes" });
  ok("a saved note reaches both open windows as a notes event");

  await api.call("POST", "/api/groups", { name: "Live group" });
  assert.deepEqual(await first.next(), { table: "note_groups" });
  await api.sql("UPDATE tasks SET title = title WHERE false");
  assert.deepEqual(await first.next(), { table: "tasks" }, "even a statement that changes no row announces itself");
  ok("groups and tasks are announced by their table's name");

  second.close();
  await saveNote("After one window closed");
  assert.deepEqual(await first.next(), { table: "notes" });
  ok("a window that closes its stream doesn't stop the others'");
});


test("the browser version: signing in, sessions, and a text-only app", async (t) => {
  const ok = (label) => t.diagnostic(label);
  const remote = { "X-Forwarded-For": "100.101.102.103" };
  const call = (method, path, body, headers = {}) =>
    api.call(method, path, body, { base: shared, headers: { ...remote, ...headers } });
  const signIn = async (password = PASSWORD) => {
    const res = await fetch(`${shared}/api/auth/login`, {
      method: "POST",
      headers: { ...remote, "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const cookie = res.headers.getSetCookie().find((line) => line.startsWith("__Host-argonaut_session="));
    return { res, cookie, header: cookie ? { Cookie: cookie.split(";")[0] } : {} };
  };

  let res = await api.call("GET", "/api/health", undefined, { headers: remote });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /isn't shared/);
  ok("with sharing not set up, nothing from another machine gets in");

  res = await api.call("GET", "/api/notes", undefined, { base: shared });
  assert.equal(res.status, 200, "this PC needs no sign-in");
  res = await api.call("GET", "/api/auth/session", undefined, { base: shared });
  assert.deepEqual(res.data, {
    local: true,
    signedIn: true,
    passwordSet: false,
    features: { assistant: true, voice: true, generateTests: true },
  });
  ok("this PC is always signed in, with the whole app");

  res = await call("GET", "/api/notes");
  assert.equal(res.status, 401);
  assert.equal(res.data.signedOut, true);
  for (const path of ["/API/notes", "/Api/Notes/", "//api/notes", "/api/notes/"]) {
    assert.equal((await call("GET", path)).status, 401, `${path} is routed like /api/notes, so it needs a session too`);
  }
  assert.equal((await call("GET", "/api/health")).status, 200);
  res = await call("GET", "/api/auth/session");
  assert.equal(res.data.signedIn, false);
  assert.equal(res.data.local, false);
  ok("from another machine, signed out, only the health check and signing in answer");

  assert.equal((await signIn()).res.status, 403, "no password set yet");
  res = await call("POST", "/api/auth/password", { password: PASSWORD });
  assert.equal(res.status, 401, "the password can't be set from another machine, signed out");
  res = await api.call("POST", "/api/auth/password", { password: "short" }, { base: shared });
  assert.equal(res.status, 400);
  res = await api.call("POST", "/api/auth/password", { password: PASSWORD }, { base: shared });
  assert.equal(res.status, 204);
  const stored = await api.sql("SELECT hash FROM auth_password");
  assert.match(stored, /^scrypt\$131072\$8\$1\$/);
  assert.ok(!stored.includes(PASSWORD));
  ok("the password is set from this PC only, at least 12 characters, kept as a scrypt hash");

  let attempt = await signIn("not the password at all");
  assert.equal(attempt.res.status, 401);
  assert.equal(attempt.cookie, undefined);
  const session = await signIn();
  assert.equal(session.res.status, 200);
  assert.match(session.cookie, /^__Host-argonaut_session=[\w-]{43}; Path=\/; Max-Age=7776000; HttpOnly; Secure; SameSite=Strict$/);
  const token = session.cookie.split(";")[0].split("=")[1];
  assert.equal(await api.sql("SELECT count(*) FROM auth_sessions"), "1");
  assert.equal(await api.sql(`SELECT count(*) FROM auth_sessions WHERE token_hash = convert_to('${token}', 'UTF8')`), "0");
  ok("signing in sets a private __Host- session cookie; only a hash of its token is stored");

  res = await call("GET", "/api/notes", undefined, session.header);
  assert.equal(res.status, 200);
  res = await call("GET", "/api/auth/session", undefined, session.header);
  assert.deepEqual(res.data.features, { assistant: false, voice: false, generateTests: false });
  assert.equal(res.data.signedIn, true);
  for (const [method, path] of [
    ["GET", "/api/chat/status"],
    ["POST", "/api/chat"],
    ["POST", "/api/speech/transcribe"],
    ["POST", "/api/tests/generate"],
    ["POST", "/api/tests/generate/"],
    ["POST", "/API/Chat"],
    ["POST", "/api/Speech/transcribe"],
  ]) {
    res = await call(method, path, method === "GET" ? undefined : {}, session.header);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.match(res.data.error, /browser version/);
  }
  assert.equal((await call("POST", "/api/spelling/check", { text: "hello" }, session.header)).status, 503, "spelling is part of it (no speller in tests)");
  res = await call("POST", "/api/auth/password", { password: "a new password from afar" }, session.header);
  assert.equal(res.status, 403, "nor signed in: only on this PC");
  ok("signed in, the browser version works, without the assistant, speech or generated tests");

  const stream = await listen(shared, { ...remote, ...session.header });
  t.after(() => stream.close());
  await saveNote("Seen in the browser version", shared);
  assert.deepEqual(await stream.next(), { table: "notes" });
  ok("the browser version gets live updates");

  let raw = await get(shared, "/api/notes", { Host: HOST, ...session.header });
  assert.equal(raw.statusCode, 200, "the Tailscale name, signed in");
  raw = await get(shared, "/api/notes", { Host: HOST });
  assert.equal(raw.statusCode, 401, "under the Tailscale name a session is needed even without forwarding headers");
  raw = await get(shared, "/api/notes", { Host: "evil.example", ...session.header });
  assert.equal(raw.statusCode, 403, "other names are still refused");
  ok("the Tailscale name needs a session, and other names never get in");

  const again = await signIn();
  const other = await signIn();
  await api.sql(`UPDATE auth_sessions SET last_seen_at = now() - interval '31 days'`);
  assert.equal((await call("GET", "/api/notes", undefined, again.header)).status, 401);
  ok("a session unused for 30 days has ended");

  const a = await signIn();
  const b = await signIn();
  res = await call("POST", "/api/auth/logout", {}, a.header);
  assert.equal(res.status, 204);
  assert.match(res.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await call("GET", "/api/notes", undefined, a.header)).status, 401);
  assert.equal((await call("GET", "/api/notes", undefined, b.header)).status, 200);
  res = await call("POST", "/api/auth/logout", { everywhere: true }, b.header);
  assert.equal((await call("GET", "/api/notes", undefined, b.header)).status, 401);
  assert.equal(await api.sql("SELECT count(*) FROM auth_sessions"), "0");
  ok("signing out ends that session; signing out everywhere ends them all");

  const c = await signIn();
  await api.call("POST", "/api/auth/password", { password: `${PASSWORD}!` }, { base: shared });
  assert.equal((await call("GET", "/api/notes", undefined, c.header)).status, 401);
  ok("a new password ends every session");

  const burst = await Promise.all(Array.from({ length: 8 }, () => signIn("parallel wrong guess")));
  const statuses = burst.map((attempt) => attempt.res.status);
  assert.equal(statuses.filter((status) => status === 401).length, 1, `one check at a time: ${statuses}`);
  assert.ok(statuses.every((status) => status === 401 || status === 429));
  // The same module the app uses (loaded by the harness once the test database was set).
  (await import("../src/auth.ts")).resetLoginBrake();
  ok("parallel guesses don't slip past the brake: one password check runs at a time");

  for (let i = 0; i < 5; i += 1) assert.equal((await signIn("wrong wrong wrong")).res.status, 401);
  res = (await signIn(`${PASSWORD}!`)).res;
  assert.equal(res.status, 429, "after five wrong passwords, even the right one waits");
  assert.match((await res.json()).error, /Too many wrong passwords/);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal((await signIn(`${PASSWORD}!`)).res.status, 200);
  ok("wrong passwords slow down: after five, each try waits longer");
  void other;
});
