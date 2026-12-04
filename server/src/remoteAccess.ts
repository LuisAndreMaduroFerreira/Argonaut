import type { Request, RequestHandler } from "express";
import { validSession } from "./auth.js";
import { HttpError } from "./errors.js";

// Who may use Argonaut, and how much of it.
//
// On this PC (the Windows window, the dev server) Argonaut is reached as localhost, and only
// this PC can reach it so, because its ports are bound to loopback. That's the full app, with
// no sign-in.
//
// The browser version, on another machine, comes in through Tailscale Serve, which runs on this
// PC and passes requests on to localhost. Those requests carry the forwarding headers Serve
// adds, or the PC's Tailscale name as Host. They must be signed in (auth.ts), and they get a
// text-only app: no assistant, no speech, no generated tests.
//
// Signed out, only the page itself (so the sign-in screen can show), the health check and
// signing in are let through.

export function hostName(req: Request): string {
  return (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
}

// Through a proxy (Tailscale Serve), or addressed by the name sharing uses.
export function isRemote(req: Request, shareHosts: readonly string[]): boolean {
  return (
    req.headers["x-forwarded-for"] !== undefined ||
    req.headers["forwarded"] !== undefined ||
    req.headers["tailscale-user-login"] !== undefined ||
    shareHosts.includes(hostName(req))
  );
}

const OPEN_TO_SIGNED_OUT = new Set(["/api/health", "/api/auth/session", "/api/auth/login"]);

// What the browser version leaves out: the assistant, speech, tests written by the LLM, and
// pairing with peers (the browser version is not a peer).
const NOT_IN_BROWSER = [/^\/api\/chat(\/|$)/, /^\/api\/speech(\/|$)/, /^\/api\/tests\/generate$/, /^\/api\/sync(\/|$)/];

// The path as Express routes it: case doesn't matter and a trailing slash is ignored, so
// "/API/notes/" reaches the same handler as "/api/notes". Every check here uses this form.
export function routePath(path: string): string {
  return path.toLowerCase().replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
}

export function inBrowserVersion(path: string): boolean {
  const route = routePath(path);
  return !NOT_IN_BROWSER.some((pattern) => pattern.test(route));
}

export function remoteAccess(shareHosts: readonly string[]): RequestHandler {
  return (req, _res, next) => {
    if (!isRemote(req, shareHosts)) {
      next();
      return;
    }
    if (shareHosts.length === 0) {
      next(new HttpError(403, "Argonaut isn't shared with other machines"));
      return;
    }
    const path = routePath(req.path);
    const isApi = path === "/api" || path.startsWith("/api/");
    // The page and its files: the sign-in screen is part of the app.
    if (!isApi || OPEN_TO_SIGNED_OUT.has(path)) {
      next();
      return;
    }
    validSession(req)
      .then((signedIn) => {
        if (!signedIn) throw new HttpError(401, "Sign in to use Argonaut here", { signedOut: true });
        if (!inBrowserVersion(req.path)) throw new HttpError(403, "That isn't part of the browser version");
        next();
      })
      .catch(next);
  };
}
