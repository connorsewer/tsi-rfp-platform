# How threads work

How the build is run: who does what, how threads avoid colliding, the usage limits, which model does which work, and how a PR gets from a branch to `main`. `AGENTS.md` holds the rules every thread must follow; this file holds the mechanics.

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
- **Hotspots.** Many threads touch these files. When a second open PR touches one, it merges `main` into its branch and goes green again before it merges. A repo-wide rename needs an exclusive window from the coordinator.
  - `src/lib/domain/enums.ts`, `src/lib/domain/schema.ts`, `src/lib/domain/events.ts`, `src/lib/activity/events.ts`, `src/config/policy.ts`
  - `docs/DECISIONS.md`, `AGENTS.md`, `docs/DESIGN.md`
  - `src/instrumentation.ts`, `src/lib/time/zone.ts`, `src/lib/rfp/stages.ts`, `src/lib/today/acts.ts`, `src/lib/export/proposal/fill.ts`
  - `src/lib/shell/me.ts`, `src/lib/shell/state.ts`, `src/lib/shell/action-gates.ts`, `src/lib/actions/registry.ts`, `src/lib/shell/action-scan.ts`, `src/lib/actions/parity.ts`
  - `src/app/layout.tsx`, `src/app/rfps/[rfp_id]/layout.tsx`, `src/app/settings/system/page.tsx`
  - `src/components/rfp/rfp-header.tsx`, `src/components/shell/app-shell.tsx`, `src/components/shell/right-dock.tsx`, `src/components/shell/top-bar.tsx`
- **File windows.** Before editing files another thread may be working in, ask the coordinator for a window over them, and stay inside it. Ask again to widen it.

## Usage

Connor, 10 Oct: every thread shares one weekly Claude limit. Whatever a session reads stays in its context and is paid for again on every later step, so keep output out.

- Checks are already quiet when an agent runs them: vitest picks its minimal reporter (a passing full run prints about 1.7 KB), and tsc and eslint print only problems. Keep it that way: no `--reporter=verbose`, no piping logs into context. Iterate with the tests for what you touched (`npx vitest run <paths>`, or `npx vitest run --changed origin/main`), and run the whole suite once before you open or update a PR. Never paste a full run, a CI log or a long diff into a reply, a note or a file. Read long files in parts.
- Run `npm test` before and after every change.
- Long commands run in the background.
- Hand check runs and searches to the Haiku subagents in `.claude/agents/`: `test-runner` runs checks and returns only failures, and `scout` answers "where is X" read-only.
- At most four threads work at once; the coordinator queues the rest.
- Actions minutes are paid for too (the monthly budget stops every job when it runs out). Batch fixes into one push. Re-run a failed job at most once, and only when it died before any test ran (checkout, install, no runner).
- A review reads the diff (`git diff origin/main...HEAD`) and the author's CI result, then runs typecheck and the tests for the changed files. It runs the full suite only when CI has not run on that head or the PR changes test setup.

## Models by task

Fable for coordination, review and design (Sonnet may review a UI-only or copy-only PR); Opus for implementation that touches a hotspot, a migration, Ask's tools or security; Sonnet for ordinary implementation, copy, docs, screenshots and fix-ups; Haiku for mechanical runs (re-running checks, listing files, regenerating snapshots).

## Skills

- UI work reads `.impeccable.md` (the brand file at the repo root; not a skill) and `docs/DESIGN.md`, and uses the `tsi-design-system` skill (brand) and the repo skills in `.claude/skills/`: `interface-design` (product-UI craft), `baseline-ui` (deslop pass), `web-design-guidelines` and `fixing-accessibility` (review), and `quieter`, `distill`, `subtractive-design`, `design-for-repetition` and `polish` (cutting noise and finishing a change). See D-008.
- Engineering work uses four repo skills in `.claude/skills/`, adapted from Matt Pocock's (MIT; Connor's go on 8 Oct):
  - `tdd`: red, then green, at agreed seams;
  - `codebase-design`: deep modules;
  - `domain-modeling`: keeps `docs/GLOSSARY.md` and the decisions current;
  - `to-tickets`: splits a work order into tracer-bullet tickets.

  The app's words are in `docs/GLOSSARY.md`.
- UI checks without Nikki's data: the fixture command is in `docs/demo-data.md`.

## Commits and CI

- Conventional commits (coordinator only).
- CI (`.github/workflows/ci.yml`) runs typecheck, lint, test, evals, build and the browser checks on every PR that is ready for review and on every push to `main`. A draft PR runs nothing (the draft rule is in `AGENTS.md`). Marking the PR ready for review starts the one CI run. Each push after that runs CI again, so push fixes together. Merge only on green.

## Spend checks

The rule (every model call is charged to someone and passes `ensureSpendAllowed`) is in `AGENTS.md`; the numbers are in D-182, D-158 and `src/config/policy.ts`. Two mechanics those don't spell out:

- Self-checks that spend money say so and cap themselves.
- A refusal at a limit writes an `ai_runs` row with status `refused_ceiling` (`ensureSpendAllowed` in `src/lib/ai-gateway/spend.ts`). A background run is charged to the system unless its payload names an owner (`src/lib/domain/charge.ts`).
