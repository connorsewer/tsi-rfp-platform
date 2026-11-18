#!/usr/bin/env bash
# The built app on a throwaway copy of the UI fixture, for the load run (scripts/load/fixture.sh, G-30)
# and the browser checks (tests/e2e, G-31). One place for what such a server may do:
#
#   scripts/fixture-server.sh <port> <database path>     # after `npm run build`; runs in the foreground
#
# The database is a fresh fixture at the path given (scripts/seed-ui-fixture.ts); data/rfp.sqlite is
# never opened. No model key reaches the server and every background timer that can switch off is off,
# so nothing spends and nothing leaves the machine. The one left is the email-reminder check: with no
# mail relay it sends nothing, and its first tick (one minute in) writes one health row.
# FIXTURE_SEED_EXTRA names a tsx script run after the seed, on the same database (the e2e one mints a
# review link). Sign-in, the site password and Ask's flags come from the caller's environment.
set -euo pipefail
cd "$(dirname "$0")/.."

port="$1"
export DATABASE_PATH="$2"
export NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
# Nothing spends: no model keys. Nothing runs in the background: no queue recovery, routines, CRM sync,
# portal watch, library sweep (it would run at boot on a fresh fixture and write mid-run), fact links
# check, backup or retention purge (its first check, three minutes in, would queue a purge job mid-run).
export OPENAI_API_KEY="" ANTHROPIC_API_KEY="" TYPESAFE_API_KEY="" GOOGLE_API_KEY="" AZURE_API_KEY="" SAM_API_KEY=""
export RECOVER_JOBS=off AGENT_ROUTINES=off CRM_SYNC=off PORTAL_WATCH=off LIBRARY_SWEEP=off BACKUP=off RETENTION=off FACT_LINKS_CHECK=off
unset SMTP_URL

npx tsx scripts/seed-ui-fixture.ts
if [ -n "${FIXTURE_SEED_EXTRA:-}" ]; then npx tsx "$FIXTURE_SEED_EXTRA"; fi
exec node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$port"
