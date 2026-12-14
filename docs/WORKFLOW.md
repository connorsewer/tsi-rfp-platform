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

- **Merge approval.** A thread merges its own PR when CI is green and it has tested the change itself. While the PR is still a draft it sends the coordinator the PR number and the files it touched; the coordinator routes the PR to the reviewers its tier calls for (`REVIEW.md`: none for docs, one for a light PR, Code and Design otherwise), passes back the verdict, and sequences merges. Before that request, the builder runs its own fresh-context `/code-review` pass (`REVIEW.md`). Every review request names the owner thread id, so the verdict and any re-confirm find their way back to the builder. A PR merges only at a head that a reviewer's CONFIRMED line names; the one exception is a later merge of `main` whose remerge-diff is empty. A NOT YET at one head is never cleared by a push that nobody re-checked (retro 11-30: one PR merged at a head after a NOT YET at an earlier head, and four PRs had no route back from review). The thread fixes what the verdict marks, still on the draft, in one push; the re-confirm reads only that push, and a MUST still open after two rounds goes back to the coordinator rather than into a third push. Then it asks for the merge slot. A PR with a migration gets the migration number with the slot, not before, and renumbers its journal entry once then (`AGENTS.md`). Stale Ask replays on a draft are not a finding: the builder runs `eval:ci` on the review head and names the stale ids in its review request, and the reviewer notes them as "key mover: re-record in the slot", never FIX FIRST (`docs/evals/README.md`). The PR body follows `.github/pull_request_template.md`; its "Rows on live" section says what happens to rows already on live.
- **The merge slot (D-237).** One PR at a time holds it, handed out by the coordinator. The holder merges `main`, runs the full suite locally, pushes once and marks the PR ready, which starts its one CI run, and merges as soon as it is green. Because nothing else merges in between, the run on `main` after the merge finds the same files already passed and takes a minute instead of twenty. On red the holder fixes and pushes once more, or gives the slot back if the fix is not quick. A Markdown-only PR needs no slot.
- **Product rules are the thread's to pick.** Do not ask Connor product-rule questions (who may do what, which record wins, how a tie breaks). Pick the simplest rule that matches how the app already works, record it in the decision entry and keep going; never park a step on him (Connor, 12-13).
- **Saying what people will notice.** A PR whose change a person will see or feel says so in one line, in the PR and to the coordinator, who tells Connor.
- **Hotspots.** Many threads touch these files. When a second open PR touches one, it merges `main` into its branch before it merges (the merge slot does this for every PR). A repo-wide rename needs an exclusive window from the coordinator.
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
- Actions minutes are paid for too (the monthly budget stops every job when it runs out; D-237). A full CI run is 15 to more than 40 billed minutes (on 12-01 the single `check` job took 56 minutes and timed out at its 60-minute limit twice on #1217, so CI now runs its parts in parallel jobs and a run ends in about 20 minutes; a part that grows slow gets another shard, not a longer limit); the week to 16 Oct spent about 9,500, mostly on second and third runs of the same PR (review fixes, `main` moving) and on full runs on `main` after a PR merged out of date. So: one CI run per PR, in the merge slot (above); reviews and fixes happen on the draft; no push to a ready PR while its run is going unless it fixes that run; one PR per piece of work, with nits and follow-ups riding in the thread's next PR rather than their own. Re-run a failed job at most once, and only when it died before any test ran (checkout, install, no runner). Re-run only that job ("Re-run failed jobs"): an e2e shard re-run reads the build from the first attempt. Never re-run a job after its tests have started, with one exception: a job cancelled at the job time limit while every test so far passed may be re-run once; a second time-limit cancel goes to the coordinator, because the limit is too short (retro 11-09: #962 was cancelled twice at the old 40-minute limit). A test that fails on two different PRs is a bug, not a flake: the second failure blocks any re-run of it; the second thread tells the coordinator, who starts a fix thread for it, and the thread merges after that fix (retro 11-09: `eval` run.test, phone-rows.spec and the heading check were each re-run as flaky on two PRs). Do not patch or loosen the test to get green (retro 11-02: the Requirements "list is confirmed" race failed six PRs and took three fix PRs, #816, #837 and #838).
- A review reads the draft's diff (`git diff origin/main...HEAD`) and the author's local full-run result, then runs typecheck and the tests for the changed files. It runs the full suite only when the PR changes test setup. CI runs later, once, in the merge slot.

## Models by task

Fable for coordination, review and design (Sonnet may review a UI-only or copy-only PR); Opus for implementation that touches a hotspot, a migration, Ask's tools or security; Sonnet for ordinary implementation, copy, docs, screenshots and fix-ups; Haiku for mechanical runs (re-running checks, listing files, regenerating snapshots).

## Skills

- UI work reads `.impeccable.md` (the brand file at the repo root; not a skill), `docs/DESIGN.md` and the pattern files it names in `docs/ui/patterns/`, and uses the `tsi-design-system` skill (brand) and the repo skills in `.claude/skills/`: `interface-design` (product-UI craft), `baseline-ui` (deslop pass), `web-design-guidelines` and `fixing-accessibility` (review), and `quieter`, `distill`, `subtractive-design`, `design-for-repetition` and `polish` (cutting noise and finishing a change). See D-008.
- Engineering work uses four repo skills in `.claude/skills/`, adapted from Matt Pocock's (MIT; Connor's go on 8 Oct):
  - `tdd`: red, then green, at agreed seams;
  - `codebase-design`: deep modules;
  - `domain-modeling`: keeps `docs/GLOSSARY.md` and the decisions current;
  - `to-tickets`: splits a work order into tracer-bullet tickets.

  The app's words are in `docs/GLOSSARY.md`.
- UI checks without Nikki's data: the fixture command is in `docs/demo-data.md`.

## Page fit

DESIGN.md's rules say how a thing is drawn; `docs/ui/pages/charters.md` says what each page is for, what belongs on it and how much it holds, and `docs/ui/pages/app-map.md` says which page owns each fact and act. A UI PR is checked against both, so that changes which each follow the rules don't add up to a crowded page or a fact in three places.

- **Before building.** A PR that adds a section, card, act, column, tab or stage-bar item says in the first line of its body which page, which charter region it joins, and what it displaces or why the budget allows it. If it doesn't fit the charter, it is a design question, not a build: the thread asks where it belongs before writing code. A fix for a person's feedback answers "where does this belong" before "add it where they noticed".
- **Charters move with the page.** A PR that changes a page's job, regions, primary act or budget updates its charter in the same PR.
- **Whole pages, before and after.** The Design review gets the full page at 1280 and 400, light and dark, on `main` and on the branch (`scripts/design-shots.ts --pages`), not a crop of the change. Shoot with `--db <fixture path>`: the shooter fails if a page load adds rows the fixture didn't expect (`KNOWN_WRITES` names the background writes it allows), so every shot shows one state.
- **Ripple check.** A PR that touches shared parts (`src/components/ui`, `src/components/tsi`, `src/components/shell`, `src/components/rfp/stage-bar.tsx`, `src/components/rfp/rfp-header.tsx`, `src/app/globals.css`) shoots every page on `main` and on the branch and lists the pages that changed (the diff tool is in the project's `design-cohesion/tools`). A page that changed and wasn't meant to is a finding. This runs on the thread's machine, never in Actions.
- **Self-check before review.** Before asking for a Design review, the builder reads its own whole-page shots against the page checks in `REVIEW.md` and the page's charter, fixes what it finds, and lists in the review request which rules it checked.
- **Verdict.** The Design review adds one line: "Page fit: holds / strains / breaks". Breaks doesn't merge. Strains names what to fold or move, and it goes into the next cohesion batch.
- **The check-in.** Twice a week (Monday before the retro, Thursday) every page is shot, diffed against the last run and the changed pages are reviewed against their charters and the journeys in the app map. Accepted findings land as one cohesion PR per run, fixed in the shared part, the rule or the charter, not as a nudge to one screen.

## Commits and CI

- Conventional commits (coordinator only).
- CI (`.github/workflows/ci.yml`) runs typecheck, lint, test, evals, build, the browser checks, the audit gate and the secret scan, in parallel jobs (`build`, `unit` and `e2e` in two shards each, `evals`) whose verdict is one job, `check`, on every PR that is ready for review and on every push to `main`. A draft PR runs nothing (the draft rule is in `AGENTS.md`). Marking the PR ready, in the merge slot, starts the one CI run. Each push after that runs CI again and cancels the run in progress, which is still billed. Merge only on green. `security.yml` re-runs the audit gate and secret scan on `main` each Monday.

## Spend checks

The rule (every model call is charged to someone and passes `ensureSpendAllowed`) is in `AGENTS.md`; the numbers are in D-182, D-158 and `src/config/policy.ts`. Two mechanics those don't spell out:

- Self-checks that spend money say so and cap themselves.
- A refusal at a limit writes an `ai_runs` row with status `refused_ceiling` (`ensureSpendAllowed` in `src/lib/ai-gateway/spend.ts`). A background run is charged to the system unless its payload names an owner (`src/lib/domain/charge.ts`).
