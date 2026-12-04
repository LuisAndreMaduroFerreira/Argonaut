#!/usr/bin/env bash
# How this machine's live copy stands: whether it's connected to the Windows PC, and when the
# last change it received was made there.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

case "$(database_role)" in
  t)
    say "This machine holds a live copy of the Windows PC's database (read-only)."
    docker exec argonaut-db psql -U argonaut -d argonaut -c "
      SELECT CASE WHEN r.status IS NULL THEN 'not connected: is the Windows PC on?' ELSE r.status END AS connection,
             r.sender_host AS windows_pc,
             pg_last_xact_replay_timestamp() AS last_change_copied,
             CASE WHEN pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 'nothing waiting'
                  ELSE 'applying changes' END AS behind
      FROM (SELECT 1) AS one LEFT JOIN pg_stat_wal_receiver r ON true"
    say "last_change_copied is when the last change was made, not a delay: with nothing being edited, it stays put."
    ;;
  f)
    say "This machine's database is the main one (after a switch-over). The app runs here."
    ;;
  *)
    say "The database isn't running here. Start it with: docker compose up -d argonaut-db"
    ;;
esac
