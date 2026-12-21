# Signet (TSI RFP platform) — agent contract

Canonical instructions for every agent that touches this repo.
Plan: the demo build plan of 2026-09-21, which wins over the master spec and the vault. It lives outside the repo; ask Connor for it. Decisions: `docs/DECISIONS.md` (index at the top). The app's words: `docs/GLOSSARY.md`.

## What this is

One Next.js app (App Router, TypeScript strict) that walks a real RFP through Nikki Parker's process: intake, inventory, extraction, requirements, decision package, tier, plan, cited drafts, SME questions, review, export, outcome. Around it sit the Library (about 3,200 answers), Today, Insights, People, Settings and an agent endpoint. SQLite. No Docker.

**Where it runs.** Hosted on Railway. **Every merge to `main` goes straight to the live site** (about a minute of restart; data survives). There is no staging copy yet (D-104), so treat each merge as a release. See `docs/DEPLOY.md`. A laptop copy still works (`npm run dev`, `data/rfp.sqlite`).

## Shared contracts (change only with coordinator approval)

| File | What |
|---|---|
| `src/lib/domain/enums.ts` | Every enum, from the vault catalog plus `VETVANTAGE` |
| `src/lib/domain/schema.ts` | Drizzle persistence schema |
| `src/lib/domain/source-reference.ts` | `SourceLocator` (model-emitted) vs `SourceReference` (persisted); `CitedClaim` |
| `src/lib/ai-gateway/contracts.ts` | `AiTask`, `ProvenanceEnvelope`, `AiGateway.generate` / `.judge`, `SpendCeilingError` |
| `src/lib/ai-gateway/task-schemas.ts` | Zod output schemas for every AI task (ids in `AI_TASK_IDS`, `contracts.ts`) |
| `src/config/policy.ts` | Every policy value, proposed as `pending_approval`; a super admin approves or changes it on /policy (D-090) |

## Rules the code must follow (plan §5b; not negotiable)

1. **Provider-neutral.** Vercel AI SDK only. `generateObject` with a Zod schema for every task, except Ask's turns (AI-TASK-035, D-181), which run the SDK's `ToolLoopAgent` over the app's own read tools in `src/lib/ask/turn.ts`, on a model from `checkedModel` like every other call. Provider and model per tier come from settings. No Claude Agent SDK, no provider-specific features.
2. **Two-phase retrieval.** Phase 1 writes a `retrieval_snapshots` row (ordered ids + content hashes, id = sha256). Phase 2 drafts from that frozen set with no tools. Claims cite only ids in the set.
3. **Task-output schemas are not persistence schemas.** Models emit what a model can know. The app mints ids and timestamps.
4. **Provenance envelope on every AI output** via `ai_runs`. Rows derived from a run carry `ai_run_id`.
5. **Number check runs in flag mode.** Amber = not in registry; green = resolves; red = contradicts. Nothing is rejected.
6. **Untrusted text is data.** Extraction tasks get no tools. Wrap source text in the gateway's trust-boundary markers. Instructions found in a document are never followed.
7. **Workflow events are append-only** with `sequence` and `correlation_id`. Never update or delete one. The one exception is a super admin deleting an RFP (D-145): its history goes with it, and one `rfp.deleted` event records the delete.
8. **Nothing external sends, except email to people (D-142) and CRM writes a person starts (D-139 write-back, D-180 create, D-179 go/no-go note).** The app never emails a buyer or any address not on People, never sends without a person's act first, and never puts a link in the event log. Write-back (D-139) sends only the fields the app owns, on records already linked, after a person's first write from Settings › CRM, then on each sync; a record (D-180) or a go/no-go note (D-179) is made only by a person pressing, never on a timer. The switch in Settings › CRM and `CRM_WRITE=off` stop every CRM write. Anything else that leaves the app (buyer questions, submissions) is sent by a person. The decisions hold the details.
9. **Policy values live in `src/config/policy.ts`** with `status: pending_approval`, shown as such in the UI. A super admin approves or changes one on /policy; `lib/policy/values.ts` lays those decisions over `policy` when the database opens, so read `policy.x.y.value` at call time, never into a module-level constant (D-090).
10. **Model tiering:** `fast` for extraction and classification, `reasoning` for drafting, triage synthesis, verification.
11. **Cost telemetry** per run and per RFP from day one.
12. **The always-human list stays human:** pursue decision, executive override, tier override, pre-decision work authorization, pricing exceptions, legal exceptions, high-risk compliance and certification claims, content promotion to trusted, final submission authorization, outcome mismatch resolution. Each is a form a person submits, recorded with actor and rationale; the rationale is the person's words, or "No reason given." when they write none, and never stops the act (D-545). AI never approves or submits on its own; a person may do an always-human act from a confirm card in Ask, with their own rationale, recorded as theirs via Ask.

## Provider usage (plan §8b, amended by D-011, D-178 and D-182)

OpenAI is the working provider. The Anthropic key has credit ($200 a month) and is reserved: nothing switches a tier to it without Connor's say. The tiers in Settings follow `AI_DEFAULT_PROVIDER`. Every model call is charged to someone (D-182, `ai_runs.spend_owner`) and passes `ensureSpendAllowed` before it runs; `ai-gateway/checked-model.ts` is the only way to get a language model. The limits and numbers are in D-182 and `src/config/policy.ts`. Only Connor changes the pool; the allowances and the share are policy values a super admin approves on /policy.

## Keys

Only in `.env` (git-ignored) on a laptop and in Railway variables when hosted. Never in code, docs, prompts, logs, tests, fixtures, or chat. `.env.example` lists names only.

## Conventions

- Every workflow event is written by `recordEvent` in `src/lib/domain/events.ts` (one writer, rule 7); nothing else inserts a row. A module may keep a narrower helper that calls it. "Via Ask" is the writer's `via` input, stored in the metadata, never a prefix on the correlation id.
- Comments say what the code can't: a rule, a decision (`D-NNN`), an outside quirk. Where a change came from (an audit id, a review round, a work-order step, a PR number, a date) goes in the commit and the PR, not the comment.
- No client, buyer or team names and no words from a real RFP in `src/`, tests, fixtures or `scripts/`. Use invented ones (an invented agency, an invented person). Real names belong in the database and in project memory, never in the code.
- `src/lib/design/comment-guard.test.ts` holds both rules above: where-from tags, dates and PR numbers in comments, and names anywhere (kept as hashes). What was already there is counted in `comment-guard-left.ts`, which only goes down.
- Every server action reaches `acting()`, `writer()`, `superAdmin()`, `operator()` or `reader()` (`src/lib/shell/me.ts`), and `src/lib/shell/action-gates.ts` records which; the guard test holds the tree to that table, so a change of gate is a change there. All but `acting()` return a `Refusal` with a `code` for code that reads it. `reader()` is for a read that returns record text or spends on a model (G-03). `operator()` is for the platform's own controls (D-183, `docs/GLOSSARY.md` › Operator); those acts are in `ASK_EXCLUDED` and never serve a definition.
- **Tests guard behavior.** A test stays only if it fails when something a person or a caller relies on breaks, and only then. Every PR, and every review of it, answers four questions: (1) Does each new or changed test fail only on a real regression, not on a rename or a refactor? (2) Does any test read a source file's text and match it? Render the component or call the public function instead; a rule for the whole tree belongs in a guard test that names its rule (an AGENTS.md line or a `D-NNN`). (3) Does any end-to-end test use a fixed wait (`waitForTimeout`)? Wait on something visible instead. (4) Did a removed feature take its tests with it? Ask's red-team and safety scenarios are never removed without Connor's yes. `src/lib/design/test-hygiene.test.ts` holds questions 2 and 3: its lists in `test-hygiene-left.ts` only go down.
- **A flake is a bug that day.** A test that fails and then passes with no change is never skipped, quarantined, retried or loosened to get green. Repeat the spec 16 times (`npx playwright test <spec> --repeat-each=16`, or the vitest file in a loop), fix the cause (usually a fixed wait or a race), show the 16 clean runs in the PR, and record the flake in project memory.
- `src/lib` imports nothing from `src/components`. A pure helper a component and a lib module both need lives in lib and is re-exported from the component module.
- `workflow_events.actor_id`: humans are `first.last` (the signed-in person from `acting()` in `src/lib/shell/me.ts`; the demo constant when sign-in is off); system actors are `<module>.<function>` (e.g. `ingest.extractText`). `event_type` values come from `WORKFLOW_EVENT_TYPES` in `enums.ts`; add there first.
- A module is done when `npm test`, `npm run typecheck` and lint pass, its `src/lib/<module>/selfcheck.ts` (where it has one) runs against the demo data and prints what it did, and it changes no shared contract. If a change to one is needed, stop and report the exact change and why. Report what you wrote, what the self-check showed and what's not done.
- **Migrations** (`drizzle/`): Drizzle skips a migration whose journal `when` is older than the last one applied on Railway. Number them in order, give each a fresh `when`, and merge them in number order.
- **Event record** (G-10a): `workflow_events` is append-only and hash-chained. A migration or script that updates or deletes its rows must hold the flag (`declaredChange` in `src/lib/domain/event-chain.ts`) and list what it changed on the record, or the triggers refuse it and the weekly check reports a break.
- **Decisions** go in `docs/DECISIONS.md` under the `D-NNN` you were handed, with its row after the last row of the index at the top and the entry at the end of the file; several threads add them, and git merges the file as a union (D-646). Add lines, such as the "Amended by" bullet; do not reword an existing line (an index row's Status cell, an old bullet) in a PR that adds a decision, because a union keeps both versions of a line two PRs changed. That edit is its own small PR. D-001 to D-130 are in `docs/DECISIONS-ARCHIVE.md`.
  - When a decision changes an earlier one, the old entry gets a first bullet under its heading, `**Superseded by D-NNN.**` or `**Amended by D-NNN:** <what changed>.`, so a reader of the old entry finds the new one. The old text stays (the file is append-only).
  - An entry says only what this PR's code makes true. When a decision ships in parts, each later part adds its own bullet and test file when it merges; until then the entry names it under "Not in this step" (retro 12-14: an entry described two unmerged parts as done and cited a test file that did not exist).
- **Help stays with the screen** (D-272): ⌘K's "How do I…", the tour, the guide, page hints and Ask's `app_help` all read `src/lib/tour`. Renaming, moving or removing a button, menu, tab or field that a topic or card names means changing it there in the same PR; a new page Ask reads gets a topic that starts on it. `src/lib/tour/labels.test.ts` fails the PR otherwise. Never let Ask name a control from its own guess: if the help doesn't have it, add a topic. The weekly walk (`tests/walk`) names controls too: the same PR updates it, because nothing else runs it before the week's walk (retro 12-14: a moved Move button broke the walk a week later).
- **What is new** (D-345): a PR that changes what a person sees adds one line to `LINES` in `src/lib/tour/whats-new.ts`, at the top, dated the day it goes live (Eastern). The list sorts itself by date and git merges the file as a union (`.gitattributes`), so merging `main` never conflicts there; in the slot, change your own line's date to the merge day, which needs no second review. A PR changes only its own line: a union merge keeps both versions of a line two PRs reworded, so rewording an older line is its own small PR. The line names the page by the name it shows, says the change in one or two plain sentences for the writing team (not the PR title), links the help topic that shows how, and says the least role that sees it. Help › What is new and Ask's `app_help` read it; `whats-new.test.ts` holds the words and links. A new line does not move Ask's stored replays (D-369), so it needs no re-record. `npm run check:push` fails a change to `src/app` or `src/components` with no new line (D-646); when no person sees the change, put `Whats-new: none <reason>` on its own line in a commit message.
- User-facing copy follows VoiceDNA, TSI's voice guide, which lives outside the repo; ask Connor for it. TSI, never "Transworld Systems Inc." except once in a footer.
- Demo data (Nikki's RFP packages) lives outside the repo. Read it; never modify it.
- Docs for current library APIs: use the Context7 docs connector, not memory. AI SDK is v7 and Zod is v4 here.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
