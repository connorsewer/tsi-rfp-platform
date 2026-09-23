#!/bin/sh
# Entry point for the hosted copy (Dockerfile, docs/DEPLOY.md). Laptop runs don't use it.
set -e
mkdir -p data
if [ -z "$SITE_PASSWORD" ]; then
  echo "SITE_PASSWORD is not set. Refusing to serve TSI content without the password gate." >&2
  exit 1
fi
# A snapshot from scripts/pack-hosted-data.ts, uploaded to the volume, replaces the hosted data.
if [ -f data/hosted-data.tar.gz ]; then
  echo "Restoring data/hosted-data.tar.gz."
  rm -f "$DATABASE_PATH" "$DATABASE_PATH-wal" "$DATABASE_PATH-shm"
  tar xzf data/hosted-data.tar.gz -C data
  mv data/hosted-data.tar.gz "data/hosted-data.restored-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
fi
# Opt-in: fill an empty hosted db with the UI fixture (3 demo RFPs, 60 library items).
if [ "$SEED_FIXTURE_ON_EMPTY" = "1" ] && [ ! -f "$DATABASE_PATH" ]; then
  echo "Empty database at $DATABASE_PATH: seeding the UI fixture."
  npx tsx scripts/seed-ui-fixture.ts
fi
exec npx next start -H 0.0.0.0 -p "${PORT:-3000}"
