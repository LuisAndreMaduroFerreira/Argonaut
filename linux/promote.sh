#!/usr/bin/env bash
# Switch-over: this machine's live copy becomes the main database, and the whole app runs
# here. For when the Windows PC is lost or out of action for a while.
#
# One way only: afterwards the Windows PC's database is out of date, and must NOT be used as
# the main one again until it's brought back in step (see "Switching back" in the README).
# Two machines both writing as the main one would each lose the other's changes.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
load_config

[ "$(database_role)" = "t" ] || die "This machine doesn't hold a live copy right now (see ./linux/status.sh)."

say "This makes this machine's copy the main database and runs Argonaut here."
say "Only do it if the Windows PC is off or broken, and keep its Argonaut closed afterwards."
read -r -p "Type PROMOTE to go ahead: " answer
[ "$answer" = "PROMOTE" ] || die "Nothing was changed."

step "Promoting the copy"
docker exec argonaut-db psql -U argonaut -d argonaut -Atc "SELECT pg_promote(true, 60)" | grep -q t \
  || die "The database didn't finish promoting. See: docker compose logs argonaut-db"
say "  This machine's database is the main one now."

step "Starting Argonaut here (the first time builds it, which takes several minutes)"
compose up -d --build
say ""
say "Argonaut runs here now. Open it from the menu (./linux/argonaut.sh opens it at http://localhost:8787/)."
