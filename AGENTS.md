# TSI RFX Platform — agent contract

Canonical instructions for every agent that touches this repo. `CLAUDE.md` points here.
Plan: the demo build plan of 2026-09-21, which wins over the master spec and the vault. It lives outside the repo; ask Connor for it. Board: `docs/STATUS.md`. Decisions: `docs/DECISIONS.md`.

## What this is

One Next.js app (App Router, TypeScript strict) that walks a real RFP through Nikki Parker's process: intake, inventory, extraction, requirements, decision package, tier, plan, cited drafts, SME questions, review, export, outcome. Around it sit the Library (about 3,200 answers), Today, Insights, People, Settings and an agent endpoint. Demoed 2026-09-25. SQLite. No Docker.

**Where it runs.** Hosted on Railway. **Today every merge to `main` goes straight to the live site** (`https://tsi-rfp-platform-production.up.railway.app`, about a minute of restart; data survives). There is no staging copy yet, so treat each merge as a release. The planned setup (D-104, `docs/DEPLOY.md`) has the live site deploy a `production` branch moved only by Actions › Promote to live, with `main` deploying a staging copy; it isn't set up until Connor finishes those steps. The database and files live on the `rfx-data` volume; `scripts/start-hosted.sh` starts the app there. A `SITE_PASSWORD` gate covers the whole site and `ADMIN_PASSWORD`, when set, gates admin edits. With `SIGN_IN=on` each person signs in instead and super admin is a role (D-089). See `docs/DEPLOY.md`. A laptop copy still works (`npm run dev`, `data/rfp.sqlite`).

## Roles

The build runs as a Claude project: one coordinator session and one thread session per piece of work.

- **Coordinator** triages requests, starts threads, sequences merges and keeps project memory. It doesn't hold the repo.
- **Thread sessions** own one piece of work end to end: branch, draft PR, CI green, a UI check, then merge under Connor's standing merge approval (see Working in parallel). Before merging they tell the coordinator which files they touched, then check the live Railway deploy (the staging one, once D-104 is set up). Promoting to live is the coordinator's call, at a quiet moment.
- **Connor** runs anything that changes live data (Settings › CRM import, `railway ssh` scripts). Code merges never change data on their own.
- Subagents a thread starts read, build or review. They don't post, merge or change a shared contract without the thread's say.

## Working in parallel

Several threads build at once. These rules keep their work from colliding. Who holds which files today is in project memory, not here.

- **Merge approval.** A thread merges its own PR when CI is green and it has tested the change itself. Before merging it sends the coordinator the PR number and the files it touched; the coordinator routes the PR to a reviewing thread for a read of the branch, passes back the verdict, and sequences merges that share a hotspot. The thread fixes what the verdict marks before merge, then merges `main` and merges.
- **Saying what people will notice.** A PR whose change a person will see or feel says so in one line, in the PR and to the coordinator, who tells Connor.
- **What waits for Connor.** A change to live data, or a migration that rewrites existing rows, needs Connor's explicit go first. A migration that only adds a column or a table doesn't.
- **Hotspots.** Many threads touch these files. When a second open PR touches one, it merges `main` into its branch and goes green again before it merges. A repo-wide rename needs an exclusive window from the coordinator.
  - `src/lib/domain/enums.ts`, `src/lib/domain/schema.ts`, `src/lib/domain/events.ts`, `src/lib/activity/events.ts`, `src/config/policy.ts`
  - `docs/DECISIONS.md`, `AGENTS.md`, `docs/DESIGN.md`
  - `src/instrumentation.ts`, `src/lib/time/zone.ts`, `src/lib/rfp/stages.ts`, `src/lib/today/acts.ts`, `src/lib/export/proposal/fill.ts`
  - `src/lib/shell/me.ts`, `src/lib/shell/state.ts`, `src/lib/shell/action-gates.ts`, `src/lib/actions/registry.ts`, `src/lib/shell/action-scan.ts`, `src/lib/actions/parity.ts`
  - `src/app/layout.tsx`, `src/app/rfps/[rfp_id]/layout.tsx`, `src/app/settings/system/page.tsx`
  - `src/components/rfp/rfp-header.tsx`, `src/components/shell/app-shell.tsx`, `src/components/shell/right-dock.tsx`, `src/components/shell/top-bar.tsx`
- **File windows.** Before editing files another thread may be working in, ask the coordinator for a window over them, and stay inside it. Ask again to widen it.
- **Numbers.** The coordinator hands out decision numbers (`D-NNN`) and migration numbers. Don't take the next free one yourself. If a migration number is taken by the time you merge, delete your generated migration file, merge `main`, and regenerate it with `npm run db:generate` under the same name so it gets the next number.
- **Ask evals.** A PR that changes what Ask reads (a page's view, a loader, a tool, a prompt) changes its stored replays, and CI names the scenarios to re-record. Re-record them with `npx tsx scripts/eval-ask.ts --live --cap 1 --only <the ids CI names>` (about $0.25) and commit the replays. Only a session with model spend can run it; a session without it asks the coordinator to route the run. A dependency bump of the AI SDK provider packages or the MCP SDK (Dependabot's included) changes what Ask reads too, so whoever merges it owes the re-record.
- **Model currency.** A scheduled routine checks the providers' model lists against `MODEL_CATALOG` (`src/lib/ai-gateway/settings.ts`) and opens a catalog PR with an eval comparison when something new appears. The project coordinator owns it. It never switches the models production uses; that is Connor's call.

## Shared contracts (change only with coordinator approval)

| File | What |
|---|---|
| `src/lib/domain/enums.ts` | Every enum, from the vault catalog plus `VETVANTAGE` |
| `src/lib/domain/schema.ts` | Drizzle persistence schema |
| `src/lib/domain/source-reference.ts` | `SourceLocator` (model-emitted) vs `SourceReference` (persisted); `CitedClaim` |
| `src/lib/ai-gateway/contracts.ts` | `AiTask`, `ProvenanceEnvelope`, `AiGateway.generate` / `.judge`, `SpendCeilingError` |
| `src/lib/ai-gateway/task-schemas.ts` | Zod output schemas for every AI task (ids in `AI_TASK_IDS`, `contracts.ts`) |
| `src/config/policy.ts` | Every policy value, proposed as `pending_approval`; a super admin approves or changes it on /policy (D-090) |

## Module map

```
src/lib/
  domain/        schema, enums, db, transactions, and the one writer for the record: `events.ts` (`recordEvent`), the only place a workflow_events row is inserted
  ai-gateway/    generate (Vercel AI SDK, generateObject), judge (TypeSafe "Jev" + LLM fallback), spend ceilings, cost telemetry
  chain/         the background job queue (claims, retries, recovery after a restart), the extraction chain
  intake/        mailbox import, AI-TASK-001 classification, triage, review outcomes, convert or add to an RFP
  ingest/        package upload and inventory, PDF/DOCX/XLSX text with locators -> document_chunks; every file cut into passages with the buyer's numbers and a coverage count -> document_passages, document_reads (`passages/`, parsing step 1)
  extract/       AI tasks 003, 005 (metadata, gates); requirements read on passages by 036 (what each passage is, by id) and 037 (a second read of the questions), rows copied verbatim from the passage, every passage accounted for -> requirements, requirement_reads (D-195); 004 reads addenda only
  decide/        AI tasks 006, 007, 008; bid decision, tier assignment, pre-decision auth, plan
  retrieve/      FTS5 + embeddings over content_items, passages, facts registry; two-phase retrieval -> retrieval_snapshots
  draft/         AI task 009 from a frozen snapshot; confidence profile; sources; notes; the closed-RFP refusal
  write/         the Write panel: batch drafting, checks on every version, clean approve, question owners, citations
  changes/       proposed changes (D-178): one store and one redline for Word, notes, the consistency pass and Ask
  governance/    pure TS: number check (flag mode), D3 language, trust status, promise expansion; judge consumers
  review/        response states, SME questions (011), dispatch approval, review links, risk triage
  library/       library browse, trust decisions, Inbox, rechecks, cleanup, bulk changes, labels
  facts/         the facts registry: stewardship, edits, proposals from drafts, terms
  export/        DOCX writer, XLSX fill-in-place, branded proposal templates, CRM CSV preview, Word round-trip tags
  outcomes/      submission, outcome, lessons and loss themes, similar past bids, CRM pipeline import (D-082, D-087)
  crm/           the CRM connection: adapter, Zoho reader, five-minute sync (D-136), write-back (D-139), create (D-180), the write switch
  rfp/           RFP details, close and reopen, stages, lifecycle, labels, short names, deadline words
  today/         the Today queue: one act per thing waiting on a person
  people/        SME directory: owners, backups, away, leavers
  insights/      Leadership, Library and Team rollups (read-only)
  radar/         opportunity radar: the fit read at triage (past bids like this, library share), deterministic
  portals/       the portal watch: public buyer portals read each morning into Intake, each notice with why it came in (D-143)
  freshness/     the staleness checks behind Today's "look again" acts
  actions/       every act defined once (`defineAction`): principal, role, closed check, registry. A button exports `serverAction("name", …)`; a new server action without a definition fails the parity guard (WO-ask). Ask's cards (`cards.ts`: `mintCard`, and `press`, the one way a card runs) and one write per tool call (`calls.ts`)
  ask/           Ask's conversation store (`store.ts`): conversations only their owner reads, turns saved whole at each step, "Interrupted by an update" after a restart, the model's history built on the server, review links and keys scrubbed, 90 days unless pinned or shared. The untrusted sources (`untrusted.ts`: the list, `outside()`); a step that reads one marks its conversation for good. The views (`view.ts`, `views/`): `readView(path)` returns what a page shows, through the page's own loader (moved into lib), with outside text wrapped; every page has a view or a reason (`views.test.ts`)
  agent/         MCP tools (hosted /api/mcp and stdio), agent keys, work, propose and request lanes, caps, routines
  activity/      words and views for the record (event labels, families, the activity page, an AI run's trace)
  evidence/      what the evidence panel loads for a citation or an event
  auth/          accounts, sessions, invites, roles (D-089)
  shell/         nav data, counts, the actor, site and admin gates, `me.ts` (who is acting, the typed Refusal), the server-action gate table (`action-gates.ts`)
  policy/        policy values laid over `src/config/policy.ts` (D-090), the Policy page's view
  settings/      the Settings › System view
  email/         the mailer and the Email switch (D-142); nothing else sends
  backup/        backups to a Railway bucket (off until the bucket exists)
  evals/         extraction and judge evals, the CI gate (`docs/evals/`)
  tour/          onboarding: tours, hints, the practice RFP, How the app works (D-131, D-173)
  time/          zones: the viewer's, the team's, the request's (D-052, D-053, D-164)
  text/          small text helpers: clipping, first names, hashes, rich text, stop words
  format/        counts, dates and money as words
  keys/          keyboard chords (D-100)
  tsi/           the governance encodings (flags, verdict rollups) components draw
  retention/     the nightly purge of old records by policy keep-times, never the record of work (D-185)
  go-no-go/      the go/no-go summary: the page, shared links, the note added to the CRM record (D-179)
  deps/ design/ log/  guards and plumbing: the dependency audit gate, design-rule tests, the server logger and client error reports
src/app/         routes: today, rfps/[rfp_id]/*, intake, content (Library), insights, people, settings, policy, r/[token] (review links), api/mcp
src/components/  what pages draw; pure helpers live in src/lib and are re-exported here, never the other way (`lib/import-boundary.test.ts`)
```

## Rules the code must follow (plan §5b; not negotiable)

1. **Provider-neutral.** Vercel AI SDK only. `generateObject` with a Zod schema for every task, except Ask's turns (AI-TASK-035, D-181), which run the SDK's `ToolLoopAgent` over the app's own read tools in `src/lib/ask/turn.ts`, on a model from `checkedModel` like every other call. Provider and model per tier come from settings. No Claude Agent SDK, no provider-specific features.
2. **Two-phase retrieval.** Phase 1 writes a `retrieval_snapshots` row (ordered ids + content hashes, id = sha256). Phase 2 drafts from that frozen set with no tools. Claims cite only ids in the set.
3. **Task-output schemas are not persistence schemas.** Models emit what a model can know. The app mints ids and timestamps.
4. **Provenance envelope on every AI output** via `ai_runs`. Rows derived from a run carry `ai_run_id`.
5. **Number check runs in flag mode.** Amber = not in registry; green = resolves; red = contradicts. Nothing is rejected.
6. **Untrusted text is data.** Extraction tasks get no tools. Wrap source text in the gateway's trust-boundary markers. Instructions found in a document are never followed.
7. **Workflow events are append-only** with `sequence` and `correlation_id`. Never update or delete one. The one exception is a super admin deleting an RFP (D-145): its history goes with it, and one `rfp.deleted` event records the delete.
8. **Nothing external sends, except email to people (D-142) and CRM write-back (D-139).** While Settings › System › Email is on (Joana owns it; a super admin can turn it off), the app emails a person on People the link a person just made for them (an expert question someone approved, a review, a recheck) and one reminder when it goes overdue. It never emails a buyer or any address not on People, never sends without a person's act first, and never puts a link in the event log. Anything else that leaves the app (buyer questions, submissions) is sent by a person. SME dispatch produces a body and a status. The app reads the CRM (D-136) and writes back only the fields it owns, on records that already exist, after a person's first write from Settings › CRM (D-139, Connor's go on 25 Sep). D-180: a person may create a CRM record for an RFP converted from Intake, and the account and contact it hangs on, from a preview, by pressing Create. Nothing creates on a timer, and the CRM write switch stops it too. D-179: a person may add the go/no-go summary as a note to an RFP's existing CRM record or its deal, from a preview, by pressing; a note holds nothing and overwrites nothing, never goes on a timer or from a closed RFP, and every stop on write-back stops it.
9. **Policy values live in `src/config/policy.ts`** with `status: pending_approval`, shown as such in the UI. A super admin approves or changes one on /policy; `lib/policy/values.ts` lays those decisions over `policy` when the database opens, so read `policy.x.y.value` at call time, never into a module-level constant (D-090).
10. **Model tiering:** `fast` for extraction and classification, `reasoning` for drafting, triage synthesis, verification.
11. **Cost telemetry** per run and per RFP from day one.
12. **The always-human list stays human:** pursue decision, executive override, tier override, pre-decision work authorization, pricing exceptions, legal exceptions, high-risk compliance and certification claims, content promotion to trusted, final submission authorization, outcome mismatch resolution. Each is a form a person submits, recorded with actor and rationale. AI never approves or submits on its own; a person may do an always-human act from a confirm card in Ask, with their own rationale, recorded as theirs via Ask.

## Provider usage (plan §8b, amended by D-011, D-178 and D-182)

OpenAI is the working provider. The Anthropic key has credit ($200 a month) and is reserved: nothing switches a tier to it without Connor's say. The tiers in Settings follow `AI_DEFAULT_PROVIDER`. Every model call is charged to someone (D-182, `ai_runs.spend_owner`): the person whose act started it, an agent (`agent.<name>`), or the system. Work a person starts is theirs (an act run through `runAction`, Draft all, Apply the drafting notes, Make answers agree, later Ask turns, tasks and routines); work the app runs on its own is the system's, even when a person's upload set it off, and a background run is the system's unless its payload names an owner (`lib/domain/charge.ts`). One check, `ensureSpendAllowed`, runs before every provider call: as model middleware before each step (`ai-gateway/checked-model.ts`, the only way to get a language model) and directly before each embedding batch. It holds three limits, all weekly from Monday 00:00 on TSI's clock (D-158): each provider's pool ($20 for each working writer or super admin sign-in on OpenAI, $100 on Anthropic, or `OPENAI_SPEND_CEILING_USD` when set); people's share, 75% of each pool, so system work keeps the rest; and each person's own week ($20 across every provider, $5 for a viewer's read-only Ask). A refusal writes a `refused_ceiling` row. Only Connor changes the pool; the allowances and the share are policy values a super admin approves on /policy. The import is model-free; the refine and tagging passes call Jev or OpenAI under caps and a person's go (D-020, D-027, D-070). Self-checks that spend money say so and cap themselves.

## Keys

Only in `.env` (git-ignored) on a laptop and in Railway variables when hosted. Never in code, docs, prompts, logs, tests, fixtures, or chat. `.env.example` lists names only.

## Definition of done for a module

1. Seam tests pass (`npm test`), typecheck passes (`npm run typecheck`), lint passes.
2. Exports match the contract file for the module.
3. Where the module has a self-check (`src/lib/<module>/selfcheck.ts`), it runs against the demo data and prints what it did.
4. No change to a shared contract. If one is needed, stop and report the exact change and why.
5. A short report: files written, what the self-check showed, what's not done.

## Conventions

- Every workflow event is written by `recordEvent` in `src/lib/domain/events.ts` (one writer, rule 7); nothing else inserts a row. A module may keep a narrower helper that calls it. "Via Ask" is the writer's `via` input, stored in the metadata, never a prefix on the correlation id.
- Comments say what the code can't: a rule, a decision (`D-NNN`), an outside quirk. Where a change came from (an audit id, a review round, a work-order step, a PR number, a date) goes in the commit and the PR, not the comment; `src/lib/design/comment-guard.test.ts` holds it.
- Every server action reaches `acting()`, `writer()`, `superAdmin()`, `operator()` or `reader()` (`src/lib/shell/me.ts`), and `src/lib/shell/action-gates.ts` records which; the guard test holds the tree to that table, so a change of gate is a change there. All but `acting()` return a `Refusal` with a `code` for code that reads it. `reader()` is for a read that returns record text or spends on a model (G-03). `operator()` is for the platform's own controls: models, provider keys, backups, the script policy, CRM write-back, agent key lanes and wake addresses (D-183). Those acts are in `ASK_EXCLUDED` and never serve a definition.
- `src/lib` imports nothing from `src/components`. A pure helper a component and a lib module both need lives in lib and is re-exported from the component module.
- `workflow_events.actor_id`: humans are `first.last` (the signed-in person from `acting()` in `src/lib/shell/me.ts`; the demo constant when sign-in is off); system actors are `<module>.<function>` (e.g. `ingest.extractText`). `event_type` values come from `WORKFLOW_EVENT_TYPES` in `enums.ts`; add there first.
- Run `npm test` before and after every change.
- Conventional commits (coordinator only).
- UI work reads `.impeccable.md` (the brand file at the repo root; not a skill) and `docs/DESIGN.md`, and uses the `tsi-design-system` skill (brand) and the repo skills in `.claude/skills/`: `interface-design` (product-UI craft), `baseline-ui` (deslop pass), `web-design-guidelines` and `fixing-accessibility` (review), and `quieter`, `distill`, `subtractive-design`, `design-for-repetition` and `polish` (cutting noise and finishing a change). See DECISIONS.md D-008.
- Engineering work uses four repo skills in `.claude/skills/`, adapted from Matt Pocock's (MIT; Connor's go on 8 Oct):
  - `tdd`: red, then green, at agreed seams;
  - `codebase-design`: deep modules;
  - `domain-modeling`: keeps `docs/GLOSSARY.md` and the decisions current;
  - `to-tickets`: splits a work order into tracer-bullet tickets.

  The app's words are in `docs/GLOSSARY.md`.
- User-facing copy follows VoiceDNA, TSI's voice guide, which lives outside the repo; ask Connor for it. TSI, never "Transworld Systems Inc." except once in a footer.
- Long commands run in the background.
- **Usage** (Connor, 10 Oct: every thread shares one weekly Claude limit). Whatever a session reads stays in its context and is paid for again on every later step, so keep output out:
  - Checks are already quiet when an agent runs them: vitest picks its minimal reporter (a passing full run prints about 1.7 KB), and tsc and eslint print only problems. Keep it that way: no `--reporter=verbose`, no piping logs into context. Iterate with the tests for what you touched (`npx vitest run <paths>`, or `npx vitest run --changed origin/main`), and run the whole suite once before you open or update a PR. Never paste a full run, a CI log or a long diff into a reply, a note or a file. Read long files in parts.
  - Hand check runs and searches to the Haiku subagents in `.claude/agents/`: `test-runner` runs checks and returns only failures, and `scout` answers "where is X" read-only.
  - At most four threads work at once; the coordinator queues the rest.
  - Actions minutes are paid for too (the monthly budget stops every job when it runs out). CI runs only on a ready PR, so keep the PR a draft until your local full run passes, and batch fixes into one push. Re-run a failed job at most once, and only when it died before any test ran (checkout, install, no runner).
  - A review reads the diff (`git diff origin/main...HEAD`) and the author's CI result, then runs typecheck and the tests for the changed files. It runs the full suite only when CI has not run on that head or the PR changes test setup.
  - Models: Fable for coordination, review and design (Sonnet may review a UI-only or copy-only PR); Opus for implementation that touches a hotspot, a migration, Ask's tools or security; Sonnet for ordinary implementation, copy, docs, screenshots and fix-ups; Haiku for mechanical runs (re-running checks, listing files, regenerating snapshots).
- **Migrations** (`drizzle/`): Drizzle skips a migration whose journal `when` is older than the last one applied on Railway. Number them in order, give each a fresh `when`, and merge them in number order. The coordinator hands out the number (Working in parallel).
- **Event record** (G-10a): `workflow_events` is append-only and hash-chained. A migration or script that updates or deletes its rows must hold the flag (`declaredChange` in `src/lib/domain/event-chain.ts`) and list what it changed on the record, or the triggers refuse it and the weekly check reports a break.
- **Decisions** go in `docs/DECISIONS.md` under the `D-NNN` the coordinator hands out; several threads add them.
  - When a decision changes an earlier one, the old entry gets a first bullet under its heading, `**Superseded by D-NNN.**` or `**Amended by D-NNN:** <what changed>.`, so a reader of the old entry finds the new one. The old text stays (the file is append-only).
- **CI** (`.github/workflows/ci.yml`) runs typecheck, lint, test, evals, build and the browser checks on every PR that is ready for review and on every push to `main`. A draft PR runs nothing. Open the PR as a draft while you iterate, run the full suite locally, then mark it ready for review: that starts the one CI run. Each push after that runs CI again, so push fixes together. Merge only on green.
- **UI checks without Nikki's data:** `DATABASE_PATH=data/ui-fixture.sqlite npx tsx scripts/seed-ui-fixture.ts`, then run `next dev` against it.
- Demo data (Nikki's RFP packages) lives outside the repo; see `docs/demo-data.md`. Read it; never modify it.
- Docs for current library APIs: use the Context7 docs connector, not memory. AI SDK is v7 and Zod is v4 here.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
