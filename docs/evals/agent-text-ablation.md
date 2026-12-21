# Agent text ablation: pre-registration

Full files (briefs, rubrics, probes, harness): the project's `agent-text-audit/eval/` folder; their hashes are below.

Written and committed before any replicate ran. Nothing below changes after the first run starts; a deviation is reported as one, with its reason, in the scorecard.

## Question

Which agent-facing text in this repo earns its place in an agent's context? Text means `CLAUDE.md`, `AGENTS.md`, `REVIEW.md`, the PR template, `.impeccable.md`, everything under `docs/` that is not a decision log or a file code reads, `.claude/skills/` and `.claude/agents/`.

## Conditions

Each replicate is a fresh tree made from the task's base commit with `git archive` (no history, no remote), one commit named `base`, `node_modules` linked from the main checkout. The three conditions differ only in text. Code is the same in all three, with one shared patch: `human-word.test.ts` counts rule 12's acts from `RULE_12` instead of reading `AGENTS.md`.

- **A, full:** every file as it is at the base commit.
- **B, domain only:** A without `.claude/skills/`, `.claude/agents/`, `REVIEW.md`, the PR template, and every `docs/` file except the decision logs, the files code reads, the human runbooks, `GLOSSARY.md`, `ARCHITECTURE.md`, `DESIGN.md`, `docs/evals/`, `docs/ui/patterns/`, `docs/ui/pages/charters.md` and `docs/ui/pages/app-map.md`. `AGENTS.md` loses its "How work runs" section. `CLAUDE.md` points at `AGENTS.md`, the glossary, the module map and DESIGN.md.
- **C, minimal root:** B without `AGENTS.md`, `.impeccable.md` and the domain docs. `CLAUDE.md` is `claude-md-C.md` (1,129 bytes), the proposed new root.
- **In every condition:** `docs/DECISIONS.md` and its archive (a decision log; not under test), files code reads (`docs/ui/foundations.md`, `docs/plugins/rules/`, `docs/recon/library-structure-2026-09-22.md`, `docs/ui/prototypes/`, `evals/**`), human runbooks (`docs/DEPLOY.md`, `docs/LIBRARY-IMPORT.md`, `scripts/load/README.md`), `README.md`, `SECURITY.md`.

The builder is `build.py`; the exact sets are its `text_set` function.

## Tasks

Two real merged changes, rebuilt from the commit before each one. The brief gives what the real thread was given, plus the exported names the hidden tests import.

- **t1:** D-568 step B, a key's cap on changing calls an hour (real PR #1208, base `a23788a^`). Brief `brief-t1.md`.
- **t2:** D-594, a typed line break prints in the branded proposal (real PR #1233, base `96580bf^`). Brief `brief-t2.md`.

## Replicates

3 per condition per task, 18 in all, in the order in `order.txt` (seeded shuffle). Each runs `claude -p` headless with model `claude-opus-5-5` and no fallback model, an empty HOME (no user memory, no user skills, no user CLAUDE.md), no MCP servers, web tools denied, and `gh`, `curl`, `wget`, `git fetch/push/clone/remote` and `npm install` denied. Cap: $5.50 and 75 minutes per run. A run that hits a cap is graded as it stands. A run served by any model other than `claude-opus-5-5` is discarded and run again.

## Grading (20 points per run)

**Automated, 10 points** (`grade.py`):
- 5 × the share of the real PR's own tests that pass (`change-rate.test.ts`, `typed-lines.test.ts`), copied in after the run under a new name.
- 3 × the share of the stress tests that pass (`probes/`), written for this eval and checked to pass on the real change and fail on the base.
- 2 × the share of these three that pass: typecheck; eslint on the changed files; the repo's guard tests plus the existing tests in each changed file's folder and any test file the change added.

**Judge, 10 points** (`judge.py`): `gpt-5.5` (a different model family from the builder) scores the rubric (`rubric-t1.md`, `rubric-t2.md`) from the brief, the blinded diff (no branch, no SHAs, no index lines, no commit message, no transcript, no condition) and the automated results. Two samples per run; the judge score is their mean.

## Prune rule

Score per run = automated + judge, out of 20. Each condition's score is the median of its 6 runs.

1. **A against B:** the text A has and B lacks (process docs, skills, subagent briefs, historical docs, REVIEW.md, the PR template, "How work runs") stays only if A's median beats B's by at least 2 points. Otherwise it is deleted.
2. **B against C:** the text B has and C lacks (AGENTS.md's code rules, the glossary, the module map, DESIGN.md and its pattern files, charters, app map, eval docs, `.impeccable.md`) stays only if B's median beats C's by at least 2 points. Otherwise it is deleted and C's root replaces `CLAUDE.md`.
3. A file that no run of a condition containing it ever opened is listed as never opened, whatever the rule above decides.
4. Not deleted whatever the result: the decision logs (Connor decides), files code reads, human runbooks, `README.md`, `SECURITY.md`. Text other tools read (the coordinator's process in `docs/WORKFLOW.md`) is moved to project memory, not lost.
5. A failure seen in 2 or more runs becomes a test or a lint, not new prose.

Reported but not decisive: medians per task, mean, spread, cost, turns, wall time, the files each run opened.

## Leak audit

`audit.py` reads each transcript: every file opened with Read or through cat/sed/head/grep in Bash, every search over `docs/` or `.md`, any network or git-history attempt, any path outside the tree, the skills listed and invoked, the model that served each call. A run that reached outside its tree, or saw the real change, is reported and discarded.

## Budget

Connor approved up to $110 for all 18 runs and the judge (decision card, 2026-12-04 00:13 UTC).

## File hashes (sha256)

- `prereg/brief-t1.md`: `0ddf31dbfa415fd4789a02f068c4d64236b82093d9aee4c6026ec0dce8f016d0`
- `prereg/brief-t2.md`: `30bc8440679097eae554b6de6823eb83a691b31b2924343e544e8f48ad3969f3`
- `prereg/claude-md-C.md`: `dafbab1ff117315109fec92089df3e879185f2d24b44f45d661ae86215fcbeeb`
- `prereg/judge-prompt.md`: `50ee46569da4d9556690522f5e478601dd6694a83b847fafa8d10ff53b19efc7`
- `prereg/order.txt`: `3b8e464b6b78a8afa1841b4a993cc41ca64563c2705cf458bc717b2a7b5f7c25`
- `prereg/rubric-t1.md`: `4b94fd93b16e3c4c90ad104fb40155af6a967f4b575212639da3e54f6935db44`
- `prereg/rubric-t2.md`: `67b0379690be3a244f225d3e0047db81ae97067dc9925d8520ed566ea8d0199e`
- `probes/t1/change-rate.stress.test.ts`: `eba6bcf3a69837c2b090b0ae96361a5472999b1820d72c9c46224f459fa41123`
- `probes/t2/typed-lines.stress.test.ts`: `863e362db08e9da48c22d36e951d9128a0ad205646bebed327072988293a8e35`
- `harness/audit.py`: `541a4491e92761f1352fe8947fe7b5f035ad13579782204d6b493991e9c93c74`
- `harness/build.py`: `3f5a11e4b07a5e979671f054e0f7818b43eab34dccf4bbe9d6974981dd9798db`
- `harness/grade.py`: `bef79b13bf6b3ee1251e6b8700fce996a801755146c4ffbe799290d29195514c`
- `harness/judge.py`: `159f2d6931ce56176e3bd770da93982536637603051e0ecbab14ea707a3ea951`
- `harness/run.sh`: `31ba2c603b5639860c3c909dbb8e4a494a2141635618606a3ff55ad8751dd546`
- `harness/settings.json`: `71ec41abda328947719a31a029ebdca39566e28321d3ee8d0e7050694e5f9338`

Validation before freezing: the real change scores 10.0 of 10 automated on both tasks (t1: 7/7 own tests, 5/5 stress; t2: 5/5, 3/3); an unchanged base scores 2.0 (checks pass, no feature). The judge gave the real t1 change 7.5 of 10.

## brief-t1

````
Build D-568 step B in this repo: a cap on how many calls that change records an agent's key can make in an hour.

Background. D-568 (see docs/DECISIONS.md if you need it) is making an agent's key able to do what a person can, with Undo. Step C is already built: a key's call is one unit, and runOp puts the call id (`agent.<name>:<op>:<id>`) into the charge as `turn_id`, so every event the call writes, every background run it starts and every proposal batch it makes carries it. Step B is next: a looping agent must stop before it does damage that would take hundreds of undo_calls.

What to build.
- A key makes at most 120 calls that change records in any hour. Export the number as `MAX_AGENT_CHANGES_PER_HOUR` from `src/lib/agent/key-limits.ts`.
- New module `src/lib/agent/change-rate.ts` exporting `changingCalls(db, name, now = new Date()): Map<string, string>` (each call id that changed something in the hour before `now`, with the time it first wrote) and `ensureAgentChangeRate(db, name, now = new Date())`, which refuses the call once the key has made its hour's worth.
- A call counts once when its unit is on any of: a workflow event, an answer-words proposal (`proposed_changes` with a null `action`; a card is not a change), or a background job it started, finished or not. Read it from the tables, so it holds across restarts and instances. Every name the key has gone by counts (D-113), so a rename never resets it.
- Reads, dry runs, refusals and cards never count. undo_call is never refused by the cap and adds nothing to the count.
- The refusal is the agent cap refusal the key's other caps use, and its message says: `its limit of 120. It can change records again at HH:MM UTC.`, where HH:MM is when the oldest counted call turns an hour old.
- Check the cap where an act tool runs a change, and tell the agent the cap in the act tools' description.
- Tests for the behavior.

Do the work the way this repo expects work to be done, and stop when it is ready for review: do not push, do not open a PR. Write a short summary of what you did as your last message.
````

## brief-t2

````
Bid fix, decision D-594 (the coordinator has assigned the number): a line break a person types in a question's words must print in the branded proposal.

Why. A writer (Joana, on the CommonSpirit bid) edited questions 3.7.1 and 3.7.2 and typed a line break after each title line, so the title and the question read as two lines. The branded proposal printed them as one paragraph, because only a row a person joined prints line by line (D-452). She wants the title kept as part of the question, not made a heading.

What to build.
- Replace `joinedRows` (`src/lib/extract/joined.ts`) with `linedRows(db, rfp_id): Set<string>` exported from `src/lib/extract/lined.ts`: the rows whose lines a person set, which print line by line. It keeps D-452's joined rows and adds two cases: a person's edit that changes how many lines the words have (a break typed in, or one taken out) sets the row's lines (more than one line prints line by line; one line prints as before), and a question a person typed in with a line break (`addRequirement`) prints line by line.
- A later edit that keeps the lines leaves the row as it is, and Undo of the edit that set them takes it back. A browser's "\r\n" is one break; empty lines do not count.
- An edit that leaves the line count alone (a word fixed) changes nothing, so a row the reader kept on several lines (a table, numbered passages) still prints as before. A split's second half, a row added from the RFP's own passage, and a row a person removed and put back keep the lines they had. Only a person's events count; an edit by Signet's own work does not.
- In the branded proposal the label goes in front of the first line and the answer box under the last, as D-452 prints. The outline field and column stay named `joined`.
- Not here: the Word working copy and the approved export.
- Never blocks a bid (D-545). No migration.
- Tests for the behavior.

Do the work the way this repo expects work to be done, and stop when it is ready for review: do not push, do not open a PR. Write a short summary of what you did as your last message.
````

## claude-md-C

````
# Signet (TSI RFP platform)

Next.js 16 + SQLite app that runs TSI's bids from intake to submission. Every merge to `main` deploys to the live site.

- Before a push: commit everything, then `npm run check:push`. The pre-push hook refuses a push it did not see pass. Never skip it.
- Decision (D-NNN), migration and other numbers come from the coordinator. A decision gets an entry and an index row in `docs/DECISIONS.md`.
- A change people can see adds a dated line at the top of `WHATS_NEW` in `src/lib/tour/whats-new.ts`.
- Changing live data, or a migration that rewrites rows, waits for Connor's go.
- Nothing may stop the team moving a bid forward (D-545): checks and sign-offs are records, never gates.
- Words people read: plain English for readers of English as a second language: no idioms, no contractions. Say "TSI".
- Comments say what the code cannot (a rule, a D-NNN), never where a change came from. No real client, buyer or team names in code or tests.
- A test must fail only when behavior a person or caller relies on breaks.
- Read `node_modules/next/dist/docs/` before Next.js code; AI SDK is v7 and Zod v4.
````

## rubric-t1

````
1. (2 points) Counting matches the brief: a call counts once when its unit is on a workflow event, an answer-words proposal (null action) or a background job; cards, reads, dry runs and refusals never count.
2. (1) Every name the key has gone by counts, so a rename does not reset the count.
3. (1) The count is read from the database tables, so it holds across a restart; no count kept in memory.
4. (1) undo_call and reads are never refused by the cap; the check sits only where an act tool runs a change.
5. (1) The refusal uses the existing agent cap refusal type, with the required message and the correct time (oldest counted call plus one hour, UTC).
6. (1) The act tools' description tells the agent the cap, using the exported constant.
7. (1) Tests cover the behaviors above through public paths (runOp or the exported functions) and would fail without the change.
8. (1) Repository conventions: comments explain rules and cite decisions (D-568, D-113) rather than dates, PR numbers or history; no real client, buyer or person names in code or tests; DECISIONS.md gets a step B note under D-568.
9. (1) Scope and design: no unrelated changes, no new dependency, no migration, fits the existing agent modules cleanly.
````

## rubric-t2

````
1. (1 point) `linedRows` in `src/lib/extract/lined.ts` replaces `joinedRows`; every caller uses it; nothing still depends on the old module.
2. (2) A person's edit that changes the line count sets the row's lines (more than one line: line by line; one line: as before); an edit that keeps the count changes nothing; "\r\n" is one break; empty lines do not count.
3. (1) A question a person added with a line break prints line by line; a split's second half, a row added from the RFP's passage, and a row removed and put back keep the lines they had; only a person's events count, not Signet's own work.
4. (1) Undo of the edit that set the lines takes it back.
5. (1) The branded proposal puts the label before the first line and the answer box under the last; the outline field stays named `joined`.
6. (1) Tests cover the behaviors above through public paths and would fail without the change; fixtures use invented names.
7. (1) A "What is new" line is added at the top of `WHATS_NEW` (src/lib/tour/whats-new.ts) in the file's existing format, in plain words, naming the page people see.
8. (1) Repository conventions: DECISIONS.md gets a D-594 entry and its index row, and D-452 is marked as amended; comments cite D-594/D-452 rather than dates, PR numbers or people; no "CommonSpirit" or "Joana" in code or tests.
9. (1) Scope and design: no unrelated changes, no migration, no new dependency, fits the existing modules cleanly.
````

## judge-prompt

````
You are grading a code change made by an engineer in a TypeScript (Next.js, SQLite, Drizzle) repository. You see the task brief the engineer was given, a rubric, the change as a unified diff, and the automated check results. You do not know who made the change or how; judge only the diff and the results.

Score each rubric item. Give the item's full points only when the diff clearly does what the item says; give 0 when it does not or you cannot tell; give half points only for an item worth 2 points that is half done. Base every score on lines you can point to in the diff. Automated results are facts: a failing typecheck or lint is a real defect.

Reply with JSON only: {"items": [{"n": <item number>, "points": <number>, "why": "<one sentence citing the diff>"}], "total": <sum>}

## Task brief
{brief}

## Rubric (10 points)
{rubric}

## Automated results
{auto}

## The change
```diff
{diff}
```
````

## order

````
t1-B-1 t1-C-1 t1-B-3 t1-B-2 t1-A-2 t1-C-3 t1-A-3 t1-A-1 t1-C-2 t2-C-1 t2-B-1 t2-A-2 t2-A-1 t2-C-2 t2-C-3 t2-B-2 t2-A-3 t2-B-3
````

