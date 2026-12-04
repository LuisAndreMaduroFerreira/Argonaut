import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiUnreachableError, SIGNED_OUT_EVENT, apiFetch } from "../lib/api";
import { readStorage, writeStorage } from "../lib/storage";
import { SignIn } from "../components/SignIn";

// Who's using Argonaut and how much of it they get (server/src/remoteAccess.ts).
// - The Windows window, on the PC Argonaut runs on: always signed in, the whole app.
// - The browser version, on another machine: signs in, and is text only (no assistant, no
//   speech, no generated tests).
// When the server can't be reached, the browser version still opens from what this device
// kept (the last session's answer, the notes cache), and says so.

export interface Features {
  assistant: boolean;
  voice: boolean;
  generateTests: boolean;
}

export interface SessionState {
  local: boolean;
  signedIn: boolean;
  passwordSet: boolean;
  features: Features;
}

interface SessionContextValue extends SessionState {
  // The last check couldn't reach the server; this is what the device remembered.
  offline: boolean;
  signOut: (everywhere: boolean) => Promise<void>;
}

const CACHE_KEY = "argonaut.session";
const FULL: Features = { assistant: true, voice: true, generateTests: true };
const TEXT_ONLY: Features = { assistant: false, voice: false, generateTests: false };

const SessionContext = createContext<SessionContextValue | null>(null);

function readCache(): SessionState | null {
  try {
    const raw = readStorage(CACHE_KEY);
    return raw ? (JSON.parse(raw) as SessionState) : null;
  } catch {
    return null;
  }
}

function fetchSession(): Promise<SessionState> {
  return apiFetch<SessionState>("/api/auth/session", {}, { timeoutMs: 8000 });
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState | null>(null);
  const [offline, setOffline] = useState(false);
  // Once the app has been shown it stays mounted: an ended session is signed into again over
  // it, so nothing typed is lost.
  const [shown, setShown] = useState(false);
  // Signed out from this browser on purpose, rather than a session that ran out.
  const [signedOutHere, setSignedOutHere] = useState(false);

  const check = useCallback(async () => {
    try {
      const next = await fetchSession();
      if (next.signedIn) setSignedOutHere(false);
      setSession(next);
      setOffline(false);
      if (next.signedIn) writeStorage(CACHE_KEY, JSON.stringify(next));
    } catch (cause) {
      const cached = readCache();
      setOffline(cause instanceof ApiUnreachableError);
      // Offline, the device's own copy opens as it was last time; a device that never signed
      // in has nothing to open.
      setSession(cached ?? { local: false, signedIn: false, passwordSet: true, features: TEXT_ONLY });
    }
  }, []);

  useEffect(() => {
    void check();
    const signedOut = () => setSession((current) => (current ? { ...current, signedIn: false } : current));
    window.addEventListener(SIGNED_OUT_EVENT, signedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, signedOut);
  }, [check]);

  useEffect(() => {
    if (session?.signedIn) setShown(true);
  }, [session?.signedIn]);

  const signOut = useCallback(async (everywhere: boolean) => {
    await apiFetch("/api/auth/logout", { method: "POST", body: JSON.stringify({ everywhere }) });
    writeStorage(CACHE_KEY, "");
    setSignedOutHere(true);
    setSession((current) => (current ? { ...current, signedIn: false } : current));
  }, []);

  const value = useMemo<SessionContextValue | null>(
    () =>
      session && {
        ...session,
        features: session.local ? FULL : { ...TEXT_ONLY, ...session.features },
        offline,
        signOut,
      },
    [session, offline, signOut],
  );

  if (!value) return null;
  const signIn = !value.signedIn && (
    <SignIn
      passwordSet={value.passwordSet}
      offline={offline && !shown}
      overlay={shown}
      signedOutHere={signedOutHere}
      onSignedIn={check}
    />
  );
  return (
    <SessionContext.Provider value={value}>
      {shown || value.signedIn ? children : null}
      {signIn}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used inside SessionProvider");
  return context;
}
