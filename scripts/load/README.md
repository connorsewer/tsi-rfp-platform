# Load run (G-30)

50 connections (virtual users) for 30 seconds on each of five reads, against `next start` on a
throwaway copy of the UI fixture. In CI on demand (Actions › Nightly load › Run workflow, `.github/workflows/nightly.yml`) and by hand.

```sh
npm run build
scripts/load/fixture.sh            # seeds a temp fixture, starts the app on :3100, runs run.mjs, stops it
```

- **Where it runs.** `fixture.sh` seeds `scripts/seed-ui-fixture.ts` into a new temp directory and
  points `DATABASE_PATH` there; `data/rfp.sqlite` is never opened. The temp directory goes when the run ends.
- **Nothing spends.** Every model key is empty (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
  `TYPESAFE_API_KEY`, `GOOGLE_API_KEY`, `AZURE_API_KEY`, `SAM_API_KEY`), and the background timers that
  could reach out or write mid-run are off (`RECOVER_JOBS`, `AGENT_ROUTINES`, `CRM_SYNC`, `PORTAL_WATCH`,
  `LIBRARY_SWEEP`, `BACKUP`). The email-reminder check has no switch; with `SMTP_URL` unset it sends
  nothing, and its first tick, one minute in, writes one health row.
  Draft's reworded-questions pass logs "no judge" and stops.
- **Getting in.** Sign-in stays off and the site password is a random one made for the run; `run.mjs`
  sends it as Basic auth (`src/lib/shell/site-gate.ts`), so the pages read as the demo super admin,
  whose Today is the whole team queue. `ASK=on` with `CSP=enforce` turns on Ask's read.
- **Against another server:** `LOAD_URL=http://host:port SITE_PASSWORD=… node scripts/load/run.mjs`.
  `LOAD_ONLY=today,draft`, `LOAD_DURATION`, `LOAD_WARMUP`, `LOAD_CONNECTIONS`, `LOAD_JSON=out.json`,
  `LOAD_BUDGETS=file.json` and `LOAD_NO_BUDGET=1` (measure only) are in `run.mjs`'s header.

## Targets

Every target is a GET that writes nothing and calls no model. Each gets 5 s of unmeasured warm-up at
10 connections first, so route code is warm and the startup sweep has run.

| Target | Request | What it is |
|---|---|---|
| `today` | `GET /today` | Today, the team queue (`openActs` over every open RFP) |
| `draft` | `GET /rfps/<Saskatchewan>/drafting` | An RFP's Draft (Write), the fixture's RFP at drafting |
| `library` | `GET /content?q=collections` | The Library list with a search (the page `loadLibraryRows` serves) |
| `library_search` | `GET /content/hits?q=collections` | Library search, the box's FTS5 endpoint |
| `ask_read` | `GET /api/ask` | Ask's read: the person's conversations and spend. Ask's other endpoints are left out: `POST /api/ask` runs a model turn, `DELETE` stops one, and `press`, `retry` and `undo` are POSTs that write |

## Budgets

`budgets.json`: a p95 over its budget, or any failed request (not 2xx, a socket error, or no answer in
60 s), exits 1 and fails the CI run. Each budget is about twice the slowest p95 of the eight local
runs below, rounded up, to allow for a slower CI runner and the noise of a saturated single process.

| Target | p95 budget |
|---|---|
| today | 25,000 ms |
| draft | 35,000 ms |
| library | 9,000 ms |
| library_search | 1,000 ms |
| ask_read | 750 ms |

To move a budget, run `LOAD_NO_BUDGET=1 scripts/load/fixture.sh` three times on the machine that will
enforce it and set each to about twice the slowest p95.

## Before and after

Local, 4 vCPU, Node 22, one `next start` process, the UI fixture (3 RFPs, 78 library entries).
Medians of the runs. At 50 connections every HTML page saturates the single Node process, so p95 is
mostly time in the queue; read the requests column (throughput) next to it.

**Before** (`origin/main` at `ba68c11`, 3 runs, 30 s request timeout):

| Target | Requests | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|
| today | 412 | 2,748 | 10,032 | 21,030 | 0 |
| draft | 288 | 3,358 | 15,359 | 26,889 | 3 to 6 (30 s timeouts) |
| library | 638 | 2,119 | 3,510 | 12,975 | 0 |
| library_search | 5,438 | 258 | 324 | 365 | 0 |
| ask_read | 8,870 | 157 | 215 | 312 | 0 |

**After** (the Library list cached per content fingerprint, 2 runs, 60 s request timeout):

| Target | Requests | p50 ms | p95 ms | p99 ms | Errors |
|---|---|---|---|---|---|
| today | 394 | 2,699 | 10,779 | 22,077 | 0 |
| draft | 270 | 3,639 | 15,832 | 27,008 | 0 |
| library | 657 | 2,105 | 2,928 | 12,717 | 0 |
| library_search | 5,417 | 261 | 347 | 411 | 0 |
| ask_read | 7,824 | 176 | 255 | 369 | 0 |

The differences are inside run-to-run noise (today's p95 ranged 7.8 s to 12.6 s across runs of the
same build). The Draft timeouts before went away because the timeout went from 30 s to 60 s, not
because Draft got faster; its slowest requests still take about 27 s at 50 connections.

**Why the fixture shows no gain.** The fixture's library has 78 entries, where building the list
costs about 2 ms of a page that costs about 50 ms of CPU. On a library the size of the live one the
cache is what matters. Measured directly on a 3,198-entry copy of the fixture library:

| `loadLibraryRows` | per call |
|---|---|
| built (before, and after any write) | 49.2 ms |
| cached, fingerprint unchanged | 0.76 ms (0.48 ms of it the fingerprint) |

**Today's per-RFP reads, batched: tried and left out.** Reading `openActs`' eight per-RFP queries
(fields, gates, decision package, bid decision, tier, answer versions, expert questions and their
requirement labels) once for all RFPs, keyed by `rfp_id` as the loop already does for milestones and
jobs, returned the same acts and made `openActs` 14% faster on the fixture (24.8 ms to 21.3 ms). At the
page it was lost in the noise: Today's median p95 went from 10,032 ms to 10,115 ms over three runs
each, under the 10% bar for a change to a shared file, so `src/lib/today/acts.ts` is unchanged. Most
of `openActs`' time is in helpers outside that loop (final QA, buyer questions, stage checks,
section states) and in Drizzle building each query.
