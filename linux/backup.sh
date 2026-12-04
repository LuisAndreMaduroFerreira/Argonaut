#!/usr/bin/env bash
# A backup of the database, taken from this machine's copy (or its main database, after a
# switch-over), into a folder of dated files. Keeps the newest 14.
#
#   ./linux/backup.sh [folder]        # default: ~/argonaut-backups
#
# Restore one on the Windows PC with the commands under "Backups" in the README.

source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

folder="${1:-$HOME/argonaut-backups}"
keep=14
mkdir -p "$folder"
[ -n "$(database_role)" ] || die "The database isn't running here."

file="$folder/argonaut-$(date +%Y-%m-%d-%H%M).dump"
docker exec argonaut-db pg_dump -U argonaut -Fc -f /tmp/argonaut-backup.dump argonaut
docker exec argonaut-db pg_restore --list /tmp/argonaut-backup.dump >/dev/null \
  || die "The backup came out unreadable; nothing was kept."
docker cp argonaut-db:/tmp/argonaut-backup.dump "$file"
docker exec argonaut-db rm -f /tmp/argonaut-backup.dump
say "Backed up to $file ($(du -h "$file" | cut -f1))"

# Only this script's own files are counted and removed.
ls -1t "$folder"/argonaut-*.dump 2>/dev/null | tail -n +$((keep + 1)) | while read -r old; do
  rm -f -- "$old"
done
