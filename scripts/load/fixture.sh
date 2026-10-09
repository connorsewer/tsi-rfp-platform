#!/usr/bin/env bash
# G-30. Starts the built app on a throwaway copy of the UI fixture and runs the load script on it.
#
#   npm run build && scripts/load/fixture.sh
#
# The database is a fresh fixture in a temp directory (scripts/seed-ui-fixture.ts); data/rfp.sqlite
# is never opened. No model key reaches the server and every background timer that can switch off is
# off, so nothing spends and nothing leaves the machine. The one left is the email-reminder check: with
# no mail relay it sends nothing, and its first tick (one minute in) writes one health row. The site password is a random one made for this run.
# Extra environment (LOAD_DURATION, LOAD_ONLY, LOAD_JSON, LOAD_NO_BUDGET) passes through to run.mjs.
set -euo pipefail
cd "$(dirname "$0")/../.."

port="${LOAD_PORT:-3100}"
work="$(mktemp -d "${TMPDIR:-/tmp}/rfx-load.XXXXXX")"
server=""
cleanup() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

export DATABASE_PATH="$work/load.sqlite"
export SITE_PASSWORD="${SITE_PASSWORD:-load-$(node -e 'process.stdout.write(require("crypto").randomBytes(12).toString("hex"))')}"
export NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
# Nothing spends: no model keys. Nothing runs in the background: no queue recovery, routines, CRM sync,
# portal watch, library sweep (it would run at boot on a fresh fixture and write mid-run) or backup.
export OPENAI_API_KEY="" ANTHROPIC_API_KEY="" TYPESAFE_API_KEY="" GOOGLE_API_KEY="" AZURE_API_KEY="" SAM_API_KEY=""
export RECOVER_JOBS=off AGENT_ROUTINES=off CRM_SYNC=off PORTAL_WATCH=off LIBRARY_SWEEP=off BACKUP=off
unset SMTP_URL
# Ask's read endpoint answers only with Ask on, which needs the enforced script policy (lib/ask/flag.ts).
export ASK=on CSP=enforce
unset SIGN_IN ASK_ACTS

npx tsx scripts/seed-ui-fixture.ts
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$port" > "$work/server.log" 2>&1 &
server=$!

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$server" 2>/dev/null; then cat "$work/server.log" >&2; echo "The server stopped before it answered." >&2; exit 1; fi
  sleep 1
done

LOAD_URL="http://127.0.0.1:$port" node scripts/load/run.mjs || { status=$?; echo "--- server log (last 40 lines) ---" >&2; tail -n 40 "$work/server.log" >&2; exit $status; }
[ -n "${LOAD_DEBUG_LOG:-}" ] && cp "$work/server.log" "$LOAD_DEBUG_LOG"; true
