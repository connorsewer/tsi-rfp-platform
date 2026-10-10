#!/usr/bin/env bash
# G-30. Starts the built app on a throwaway copy of the UI fixture and runs the load script on it.
#
#   npm run build && scripts/load/fixture.sh
#
# The server is scripts/fixture-server.sh on a fresh fixture in a temp directory: no model key, no
# background timer, so nothing spends. The site password is a random one made for this run.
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

export SITE_PASSWORD="${SITE_PASSWORD:-load-$(node -e 'process.stdout.write(require("crypto").randomBytes(12).toString("hex"))')}"
# Ask's read endpoint answers only with Ask on, which needs the enforced script policy (lib/ask/flag.ts).
export ASK=on CSP=enforce
unset SIGN_IN ASK_ACTS

# The server's own environment (no model keys, no background timers) is scripts/fixture-server.sh's.
scripts/fixture-server.sh "$port" "$work/load.sqlite" > "$work/server.log" 2>&1 &
server=$!

# The seed runs first, then the server starts: allow two minutes for both.
for _ in $(seq 1 120); do
  if curl -fsS "http://127.0.0.1:$port/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$server" 2>/dev/null; then cat "$work/server.log" >&2; echo "The server stopped before it answered." >&2; exit 1; fi
  sleep 1
done

LOAD_URL="http://127.0.0.1:$port" node scripts/load/run.mjs || { status=$?; echo "--- server log (last 40 lines) ---" >&2; tail -n 40 "$work/server.log" >&2; exit $status; }
[ -n "${LOAD_DEBUG_LOG:-}" ] && cp "$work/server.log" "$LOAD_DEBUG_LOG"; true
