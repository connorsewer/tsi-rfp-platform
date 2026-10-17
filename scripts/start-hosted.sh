#!/bin/sh
# Entry point for the hosted copy (Dockerfile, docs/DEPLOY.md). Laptop runs don't use it.
set -e
mkdir -p data
# G-06b: the app runs as the image's unprivileged `node` user (uid 1000), never as root. The
# container starts as root only because Railway mounts the volume at /app/data owned by root:
# root hands over whatever isn't node's yet (a new volume, files a `railway ssh` restore wrote),
# then this script starts again as node. If the hand-over fails the start fails, loudly; it
# never carries on as root.
if [ "$(id -u)" = 0 ]; then
  if ! command -v setpriv >/dev/null 2>&1 || ! id -u node >/dev/null 2>&1; then
    echo "This image has no setpriv or no node user, so the site did not start rather than run as root." >&2
    exit 1
  fi
  case "${PORT:-3000}" in
    *[!0-9]*)
      echo "PORT is \"${PORT}\", which is not a port number, so the site did not start. Set PORT to a number from 1024 up." >&2
      exit 1
      ;;
  esac
  if [ "${PORT:-3000}" -lt 1024 ]; then
    echo "PORT is ${PORT}, below 1024, which only root may use. The site runs as node, so set PORT to 1024 or above." >&2
    exit 1
  fi
  mkdir -p .next/cache
  # find lists data itself too: the mount point is root's on a new volume. .next is node's from
  # the image already (Next writes .next/server/route-cache at runtime); find only hands over strays.
  if ! find data .next ! -user node -exec chown -h node:node {} +; then
    echo "Could not hand /app/data or .next to the node user, so the site did not start. Check the volume is mounted read-write." >&2
    exit 1
  fi
  if ! HOME=/home/node setpriv --reuid=node --regid=node --init-groups --inh-caps=-all --no-new-privs test -w data -a -w "$(dirname "$DATABASE_PATH")"; then
    echo "The node user cannot write /app/data after the hand-over, so the site did not start." >&2
    exit 1
  fi
  exec env HOME=/home/node setpriv --reuid=node --regid=node --init-groups --inh-caps=-all --no-new-privs sh "$0" "$@"
fi
if [ -z "$SITE_PASSWORD" ]; then
  echo "SITE_PASSWORD is not set. Refusing to serve TSI content without the password gate." >&2
  exit 1
fi
# A snapshot from scripts/pack-hosted-data.ts, uploaded to the volume, replaces the hosted data.
# An upload that did not finish (a full volume, a dropped connection) leaves a cut-off file.
# Check the whole pack reads before touching the database; otherwise the restore would set
# the live db aside, fail halfway and leave the site down. The file stays in place so the
# next upload with --overwrite replaces it.
if [ -f data/hosted-data.tar.gz ] && ! tar tzf data/hosted-data.tar.gz >/dev/null 2>&1; then
  echo "data/hosted-data.tar.gz is incomplete or damaged, so it was not restored. The site keeps its current data; upload the pack again." >&2
elif [ -f data/hosted-data.tar.gz ]; then
  echo "Restoring data/hosted-data.tar.gz."
  # The database the site had is set aside, never deleted: approvals and edits made on the
  # site since the last snapshot would otherwise be gone for good (D-050).
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  mkdir -p data/backups
  for f in "$DATABASE_PATH" "$DATABASE_PATH-wal" "$DATABASE_PATH-shm"; do
    if [ -f "$f" ]; then mv "$f" "data/backups/$(basename "$f").pre-restore-$stamp"; fi
  done
  echo "The previous database is in data/backups with the suffix .pre-restore-$stamp."
  tar xzf data/hosted-data.tar.gz -C data
  # The pack is a copy of a file kept off the volume; the volume is small, so it goes once loaded.
  rm -f data/hosted-data.tar.gz
fi
# Earlier restores kept each pack as hosted-data.restored-<time>.tar.gz and filled the volume.
rm -f data/hosted-data.restored-*.tar.gz
# A files-only library update (docs/LIBRARY-IMPORT.md): new SharePoint files go onto the shelves
# of the hosted db without replacing anything, so edits made on the site stay.
if [ -f data/library-update.tar.gz ]; then
  echo "Importing data/library-update.tar.gz into the library."
  rm -rf data/library-inbox && mkdir -p data/library-inbox
  tar xzf data/library-update.tar.gz -C data/library-inbox
  npx tsx scripts/import-library-docs.ts data/library-inbox || echo "Library update failed; the site starts with the library it had." >&2
  rm -rf data/library-inbox
  mv data/library-update.tar.gz "data/library-update.imported-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
fi
# Opt-in: fill an empty hosted db with the UI fixture (3 demo RFPs, 60 library items).
if [ "$SEED_FIXTURE_ON_EMPTY" = "1" ] && [ ! -f "$DATABASE_PATH" ]; then
  echo "Empty database at $DATABASE_PATH: seeding the UI fixture."
  npx tsx scripts/seed-ui-fixture.ts
fi
# Next itself is PID 1, with no npm or sh between it and Railway: a stop's SIGTERM goes straight
# to the server, and the log doesn't end in npm's "command failed".
exec node_modules/.bin/next start -H 0.0.0.0 -p "${PORT:-3000}"
