import { useState, type FormEvent } from "react";
import { ApiError, apiFetch, errorMessage } from "../lib/api";
import { ArgonautMark } from "./ArgonautMark";

interface SignInProps {
  passwordSet: boolean;
  // Couldn't reach the Windows PC, and this device has never signed in.
  offline: boolean;
  // Over the app, after a session ended: what was typed stays underneath.
  overlay: boolean;
  // Signed out on purpose, rather than a session that ran out.
  signedOutHere: boolean;
  onSignedIn: () => Promise<void>;
}

// The browser version's sign-in: one user, one password, set on the Windows PC.
export function SignIn({ passwordSet, offline, overlay, signedOutHere, onSignedIn }: SignInProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || password === "") return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
      setPassword("");
      await onSignedIn();
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 401
          ? "That password isn't right."
          : errorMessage(cause, "Signing in didn't work."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`sign-in ${overlay ? "sign-in-overlay" : ""}`} role="dialog" aria-modal="true" aria-labelledby="sign-in-title">
      <form className="sign-in-card" onSubmit={(event) => void submit(event)}>
        <ArgonautMark size={40} />
        <h1 id="sign-in-title" className="sign-in-title">
          {overlay && !signedOutHere ? "Sign in again" : "Argonaut"}
        </h1>
        {offline ? (
          <p className="sign-in-note">
            The Windows PC isn't answering, and this device hasn't signed in before. Turn it on, then reload.
          </p>
        ) : !passwordSet ? (
          <p className="sign-in-note">
            No password is set yet. On the Windows PC, run <code>scripts\set-password.ps1</code>, then reload.
          </p>
        ) : (
          <>
            <p className="sign-in-note">
              {signedOutHere
                ? "You're signed out. Anything not yet saved stays on this device."
                : overlay
                  ? "Your session ended. What you typed is still here, and saves once you're signed in."
                  : "Your notes, from the Windows PC."}
            </p>
            <label className="field sign-in-field">
              <span>Password</span>
              <input
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error && (
              <p className="sign-in-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="pill-btn primary sign-in-submit" disabled={busy || password === ""}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
