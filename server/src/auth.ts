import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { Request, Response } from "express";
import { pool } from "./db.js";
import { HttpError, InputError } from "./errors.js";

// Signing in from the browser version. One user, one password, server-side sessions:
// - the password is kept only as a scrypt hash, with OWASP's recommended cost (N=2^17, r=8, p=1);
// - a session is a random 256-bit token in a __Host- cookie (HttpOnly, Secure, SameSite=Strict,
//   whole site, no domain), and only the token's SHA-256 is stored;
// - a new token at every sign-in; a session ends after 30 days unused and 90 days at most;
// - signing out ends that session, "everywhere" ends them all, and a new password does too;
// - wrong passwords slow down: after 5 in a row, each try waits longer, up to 15 minutes.
// The Windows window never signs in: it's the PC Argonaut runs on (see remoteAccess.ts).

export const SESSION_COOKIE = "__Host-argonaut_session";
const IDLE_DAYS = 30;
const MAX_DAYS = 90;
// last_seen_at is written at most this often, not on every request.
const TOUCH_MS = 10 * 60 * 1000;

const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } satisfies ScryptOptions;
const KEY_BYTES = 64;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 1024;

function derive(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, options, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

// "scrypt$N$r$p$salt$hash", so the cost can be raised later without breaking stored hashes.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const options = { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem };
  const key = await derive(password, Buffer.from(salt, "base64"), options);
  return key.length === expected.length && timingSafeEqual(key, expected);
}

function readPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) {
    throw new InputError(`Use a password of at least ${PASSWORD_MIN} characters`);
  }
  return value;
}

export async function hasPassword(): Promise<boolean> {
  const result = await pool.query("SELECT 1 FROM auth_password");
  return result.rowCount === 1;
}

// A new password ends every session: whoever knew the old one is out.
export async function setPassword(value: unknown): Promise<void> {
  const hash = await hashPassword(readPassword(value));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO auth_password (only_row, hash) VALUES (true, $1)
       ON CONFLICT (only_row) DO UPDATE SET hash = EXCLUDED.hash, changed_at = now()`,
      [hash],
    );
    await client.query("DELETE FROM auth_sessions");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// --- wrong-password brake ------------------------------------------------------------------
// One user, so one counter: the tries come through Tailscale Serve, which hides who sent them.
let failures = 0;
let lockedUntil = 0;
// One password check at a time: each scrypt run takes ~128 MiB and a moment of CPU, and a burst
// of parallel guesses would otherwise all pass the brake before the first one had failed.
let checking = false;
const FREE_TRIES = 5;
const MAX_WAIT_MS = 15 * 60 * 1000;

export function resetLoginBrake(): void {
  failures = 0;
  lockedUntil = 0;
}

function checkBrake(): void {
  const wait = lockedUntil - Date.now();
  if (wait > 0) {
    const seconds = Math.ceil(wait / 1000);
    throw new HttpError(429, `Too many wrong passwords. Try again in ${seconds} s.`, { retryAfter: seconds });
  }
}

function recordFailure(): void {
  failures += 1;
  if (failures >= FREE_TRIES) lockedUntil = Date.now() + Math.min(MAX_WAIT_MS, 2 ** (failures - FREE_TRIES) * 1000);
}

// --- sessions --------------------------------------------------------------------------------
function tokenHash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export function cookieValue(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function setSessionCookie(res: Response, token: string): void {
  res.append(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${MAX_DAYS * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Strict`,
  );
}

export function clearSessionCookie(res: Response): void {
  res.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
}

async function checkPassword(password: unknown): Promise<void> {
  checkBrake();
  if (checking) throw new HttpError(429, "Another sign-in is being checked. Try again in a moment.", { retryAfter: 1 });
  checking = true;
  try {
    const row = await pool.query<{ hash: string }>("SELECT hash FROM auth_password");
    const stored = row.rows[0]?.hash;
    if (!stored) throw new HttpError(403, "No password is set yet. Set one on the Windows PC: scripts\\set-password.ps1");
    if (typeof password !== "string" || password.length > PASSWORD_MAX || !(await verifyPassword(password, stored))) {
      recordFailure();
      throw new HttpError(401, "That password isn't right");
    }
  } finally {
    checking = false;
  }
}

export async function login(req: Request, res: Response, password: unknown): Promise<void> {
  await checkPassword(password);
  resetLoginBrake();
  // A fresh token every time, and the one this browser had before is ended.
  const previous = cookieValue(req, SESSION_COOKIE);
  if (previous) await pool.query("DELETE FROM auth_sessions WHERE token_hash = $1", [tokenHash(previous)]);
  const token = randomBytes(32).toString("base64url");
  await pool.query("INSERT INTO auth_sessions (token_hash, user_agent) VALUES ($1, $2)", [
    tokenHash(token),
    String(req.headers["user-agent"] ?? "").slice(0, 300),
  ]);
  setSessionCookie(res, token);
}

// Whether the request carries a live session; keeps it alive while it's used.
export async function validSession(req: Request): Promise<boolean> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token || token.length > 100) return false;
  const hash = tokenHash(token);
  const found = await pool.query<{ last_seen_at: Date }>(
    `SELECT last_seen_at FROM auth_sessions
     WHERE token_hash = $1
       AND last_seen_at > now() - make_interval(days => $2)
       AND created_at > now() - make_interval(days => $3)`,
    [hash, IDLE_DAYS, MAX_DAYS],
  );
  const session = found.rows[0];
  if (!session) return false;
  if (Date.now() - session.last_seen_at.getTime() > TOUCH_MS) {
    await pool.query("UPDATE auth_sessions SET last_seen_at = now() WHERE token_hash = $1", [hash]);
  }
  return true;
}

export async function logout(req: Request, res: Response, everywhere: boolean): Promise<void> {
  if (everywhere) {
    await pool.query("DELETE FROM auth_sessions");
  } else {
    const token = cookieValue(req, SESSION_COOKIE);
    if (token) await pool.query("DELETE FROM auth_sessions WHERE token_hash = $1", [tokenHash(token)]);
  }
  clearSessionCookie(res);
}

// Housekeeping: sessions past their end are removed once a day.
export async function sweepSessions(): Promise<number> {
  const result = await pool.query(
    `DELETE FROM auth_sessions
     WHERE last_seen_at <= now() - make_interval(days => $1) OR created_at <= now() - make_interval(days => $2)`,
    [IDLE_DAYS, MAX_DAYS],
  );
  return result.rowCount ?? 0;
}
