-- Signing in from the browser version (another machine, through Tailscale). One user, so one
-- password: stored only as a scrypt hash, set from the Windows PC (scripts/set-password.ps1).
CREATE TABLE IF NOT EXISTS auth_password (
  only_row BOOLEAN PRIMARY KEY DEFAULT true CHECK (only_row),
  hash TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per signed-in browser. The cookie holds a random token; only its SHA-256 is stored,
-- so a copy of the database can't be used to sign in. A session ends after 30 days unused,
-- and after 90 days in any case.
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash BYTEA PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_agent TEXT NOT NULL DEFAULT ''
);
