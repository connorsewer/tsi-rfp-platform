# Work order: `ask`

Owner: the Ask thread in the Claude project. It owns behaviour, safety and architecture. The Ask UI and feel thread owns the look, motion and interaction of every surface named here, and designs against this file. Decisions: D-181 (the agency line and the design) and D-182 (spend). Design: https://claude.ai/artifact/Ut2crHodVwZ8Jc5Djue5GF. Review: https://claude.ai/artifact/FLG4g47rwjj1yGMs7NtwiF. Interface (look, motion, every state): https://claude.ai/artifact/1HfGLPcd9QL7A4sSGjmz6o. Evals: `docs/evals/ask.md`.

Ask is one conversation, on every page, that can do anything a person can do in the app except the acts on the line. It acts through the same code the buttons run, under the same permissions. Everything it touches is marked "via Ask", and every turn can be undone as one.

## Words

Use these words in code, events, tests and copy. This table gives each domain word and how it maps onto the code. Where the screen says something different, the second column gives the screen's word.

| Word | On screen | Means |
|---|---|---|
| turn | (none) | One message from a person, and everything Ask does until it answers. It has an id, `ask.<person>.<turn>`, which is the correlation id of every event and run in it. |
| conversation | conversation | The turns between one person and Ask, filed under an RFP, Across RFPs, or Library. It is private until shared with the RFP team. |
| principal | (none) | Who an action runs for: the person, their role, how the act arrived (`button`, `ask`, `task`, `routine`, `mcp`), and the correlation id. Every action runs for an explicit principal and never reads the request itself. |
| action definition | (none) | One `defineAction({...})`: name, class, who may run it, the RFP it touches, its undo kind, its input, a preview and the run. The button, MCP and Ask all serve it. |
| class | (none) | `do`, `show`, `confirm` or `line` (D-181). It is fixed in the definition. |
| the line | (none) | Acts with no tool. Ask prepares everything up to them and takes the person to the page. |
| card | proposal, or the act's own name | A server-minted record of a show or confirm action waiting for a press: action, input, preview, the versions read, and a seal (a digest of what was made, so a changed card is stale). The model never draws one. |
| press | the button's verb | A person accepting a card. Every press goes through one endpoint, which re-runs the gate and the preview first. |
| typed change | proposed change | A `proposed_changes` row that can hold any action, not only text. Text changes keep today's shape. |
| undo kind | Undo, or "Can't be undone" | `reversed` or `none`, declared per definition. Anything run on the server, as every Ask, task and routine act is, can only be reversed or not. D-100's six-second hold is a button's own behaviour on the device, not an undo kind. |
| Undo this turn | Undo this turn | Appends reversing events for the turn's writes, newest first, stops at the first it can't undo, and lists what came back and what stays. |
| via | via Ask | The principal's `via`, stored on every `ai_runs` row and in the metadata of every event the act wrote. It is never read from an id. |
| request lane | Request a decision | The MCP lane stored as `ask` (D-079), whose one tool is `ask_person`. Its screen label changes from "Ask a person" before any Ask copy ships, so "Ask" means one thing. The stored value stays, since renaming it rewrites agent keys. |
| spend owner | (none) | Who an `ai_runs` row is charged to: a person, `system`, or `agent.<name>` (D-182). |
| allowance | your $20 | A person's weekly spend: $20 for writers and super admins, $5 for viewers (D-182). |
| pool | (none) | The provider's weekly hard stop. 25% of it is held for system work. |
| meter | the running cost | What the turn has spent so far. It pauses the turn at $0.50. |
| queued message | Next | A message typed while a turn runs. It runs as its own turn only after that turn ends done. |
| clarifying question | (the question itself) | A `clarify` part: one question with up to four plain-text choices, and Skip. A choice is sent as the person's message. |
| untrusted source | (none) | Text nobody at TSI wrote: buyer files, library text imported from documents, expert replies through review links, intake email, portal listings, CRM notes, Word uploads, and outside agents' requests. The list is kept in code beside `untrusted()` (D-122). |
| marked | "read text from outside TSI" | A conversation that has read an untrusted source. It stays marked, and it never offers memory. |
| view | (none) | A page's loader registered so that `views.read(route)` returns what the page shows, as compact data. |
| footprint | (none) | The row on the page that lights once where an act landed. |
| task | task | Work that keeps running after the person leaves. It runs one job per step. |
| routine | routine | A task that runs on a schedule, from a D-103 playbook. |
| artifact | the artifact's kind | A typed thing Ask made (brief, matrix, chart, checklist, draft). It is live, cited, versioned and exportable. |
| memory | note for Ask | One line in Settings, the person's own or everyone's (D-215). Ask offers one on a card, never saves one itself. |

## Read first

- `src/lib/rules.ts`: rules 1, 6, 7, 8, 9, 11 and 12, and the shared contracts table.
- `docs/DESIGN.md`: the always-human form (line 326) and the interaction model (D-100).
- `docs/evals/README.md`, and the replay keying in `scripts/eval-extraction.ts`.
- `src/lib/changes/proposed.ts` (`propose`, `decideProposed`) and `src/components/export/changes-review.tsx`.
- `src/lib/write/clean-approve.ts` (`cleanAnswerIds`, `approveCleanAnswers`).
- `src/lib/ai-gateway/spend.ts` (`ceilingFor`, `ensureSpendAllowed`, the Jev reserve in `jevBatchLimit`) and `contracts.ts` (`SpendCeilingError`, `AI_TASK_IDS`; 034 is the highest used).
- `src/lib/agent/`: `registry.ts` (`OPS`, `LANES`, `runOp`, `practiceRefusal`), `ops.ts` (`untrusted()`, D-122), `spend.ts` (caps counted by a correlation prefix), `playbooks.ts` (the eleven D-103 playbooks) and `routines.ts`.
- `src/lib/chain/queue.ts`: `defineJobKind` and its `again`. `src/lib/chain/steps.ts`, where a step's payload carries `actor_id` and `owner_fill` still writes as the demo actor.
- `src/lib/shell/me.ts` (`currentMe`, `acting`, `writer`, `superAdmin`, the `Gate` and `Refusal` shapes) and `src/lib/rfp/lifecycle.ts` (`isClosed`).
- `EventActor` in `src/lib/review/states.ts`. No central event writer exists: about 87 files insert into `workflow_events` themselves.
- `src/lib/shell/action-gates.test.ts`, which finds server actions with a regex, and `src/lib/time/viewer-times.test.ts`, the page guard.
- `src/components/shell/app-shell.tsx` (the evidence panel, which `?ev=` links open from across the app), `src/components/shell/keymap.tsx` (`useKeys`) and `src/lib/keys/resolve.ts` (the layers).
- `src/lib/tour/practice-scope.ts` (D-132) and `src/lib/rfp/duplicates.ts`.

## How every step is built

- **Tests come first.** Write each guard, refusal and invariant below as a failing test before the code that makes it pass. The tests are named after the finding they close (C1–C5, H1–H7 in the review), so a later change that reopens one fails by name.
- **One deep module.** Callers see `defineAction`, `runAction`, `serverAction`, `toolsFor` and `press`, and nothing else. The principal, the gate, the closed check, undo and correlation live behind them. Don't add a second way to run an action.
- **Thin slices.** Each step ships behind Settings › AI › Ask. It is on for Nikki first, on practice RFPs, then for writers, then for viewers. The next step starts only after Nikki has used the last one.
- **Shared files.** `enums.ts`, `schema.ts`, `activity/events.ts`, `config/policy.ts`, `src/lib/rules.ts` and `docs/DECISIONS.md` are hotspots. Send the coordinator the file list before merging. Ask owns one migration per step; ask the coordinator for its number.
- **Shared contracts.** `src/lib/rules.ts` lists files that change only with the coordinator's approval. Step 0b changes four of them: the spend owner on `GenerateOptions` and AI-TASK-035 (`ai-gateway/contracts.ts`), the new event types (`enums.ts`), the `spend_owner` and `via` columns (`schema.ts`) and three policy values (`config/policy.ts`). Get that approval before the PR opens, with the exact change for each.
- **Before step 1** Connor sets `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` to about 30, turns backups on, and switches `CSP=enforce`.
- **Before step 2,** the first step that writes, staging (D-104) is set up. An agent that changes records meets the staging copy first.
- **Before step 3,** Connor confirms that TSI is comfortable with a record that reads "via Ask" with the person's rationale (review R11).

## Step 0a: the principal, the registry and the closed check

No change anyone sees, except that closed RFPs refuse writes in every area converted.

1. `src/lib/actions/principal.ts`:
   - `Principal` holds `person_id`, `actor_id` (what events record), `role`, `via`, `correlation_id` and an optional `turn_id`. A writer lens is added only when an action needs one.
   - (D-629: removed; `jobActor` reads who a job acts for.) `principalForJob(db, job)` never called `currentMe()`, because a job has no request. It reads `actor_id` from the job's payload, where `chain/steps.ts` already puts it, then re-reads that person's account and role, and refuses a turned-off account. With sign-in off the person is the demo super admin, as on the page.
2. `src/lib/actions/define.ts`:
   - `defineAction({ name, title, class, who, rfp?, closedOk?, undo, input, refresh?, preview?, run })` returns an `ActionDef`. `who` names a rule, `writer` or `super_admin`, so the gate table can read it. `refresh` lists the pages the act changes; it defaults to the RFP's.
   - An input field the model may leave out also takes null (`.nullish()`), and its describe says what null means ("or null for the newest"). Ask's tools reach the Responses API with no `strict` flag, which then lists every field as required, so the model fills an optional field with a guess (`to: "none"`) unless null is allowed. `acts.test.ts` holds every definition to it.
   - A ran act's sentence (its `message`, kept as `said` on a card's accepted event) is the app's own, because the work line shows it as what happened. What it names comes from records (a roster name, a question's label, a value as the act saved it), never from input words the act didn't keep.
   - `runAction(def, principal, input)` does four things in order: it parses the input, checks `who` against the principal's role, refuses a closed RFP unless `closedOk`, then runs the action.
   - Every refusal has one shape: today's `Refusal` in `shell/me.ts` (`ok: false`, `error`, `message`, and `admin` when the admin password is asked for, D-075), with its `code` widened (`lib/actions/refusal.ts`). The new codes are `not_allowed`, `rfp_closed`, `invalid_input`, `moved_on`, `over_allowance`, `on_the_line` and `stale_card`. The message says how to fix the call; a default input message names the field. Existing callers keep working, because nothing they read is removed.
   - Audit B3: every sentence a refusal or a stopped turn's note carries is in `lib/actions/refusals.ts`, in one shape: what didn't happen, why, then who can or what to do next ("That change wasn't made: your role reads this but doesn't change it. A writer or a super admin can make it."). The app's voice: no first person, no em dash, no enum, no provider's name, no dollar figure and no path, and what fills a sentence is the app's own (a roster name, a page's title, a state's label). A spend stop names the allowance and Settings › System. Lines no person reads (a hand-made request, a tool's answer to the model) stay terse. The panel shows a refused act's sentence under the answer, in the act's place, so the manual tells the model never to say it again and to give the page's button instead; the evals hold every answer to `first_person_refusal` and `restated_refusal`.
3. `src/lib/actions/server.ts`: `export const x = serverAction("name", (...the button's arguments) => input)` keeps the arguments the page already passes. It builds the principal from the request and calls `runAction`, then refreshes the act's pages. `principalFromRequest()` lives here, not in `principal.ts`, because it reads the request: it runs `writer()` or `superAdmin()`, which wrap `currentMe()`, so the request gate refuses exactly as the buttons always have, admin password included.
4. `src/lib/actions/registry.ts`: every definition is registered by name. Definitions live in `lib/` modules, beside the code they run.
   - The registry never imports a `"use server"` file. 45 of the 46 import `next/headers` or `next/cache`, and some modules they load register job kinds as they load.
   - `scanServerActions()` in `shell/action-scan.ts` lists exported actions by reading the `"use server"` files' text, with the definition each one serves. It sees `export const x = serverAction("name", …)` (H3), and the gate test reads the same line: the action's gate is its definition's `who`.
5. **The parity guard** reads the registry. It fails the build when an exported action has neither a definition nor a line in `ASK_EXCLUDED` with its reason. It starts from a baseline file (`lib/actions/parity-baseline.ts`) listing today's undefined actions as `not yet`. The baseline may only shrink: a line for an action that is gone or now defined fails, and so does a count above the ceiling in `parity.test.ts`. Signing in and the admin password are excluded. Submission is defined, with class `line`: authorizing it and recording the receipt.
6. **The tracer bullet** is Plan & assign. Convert its actions to definitions end to end, closed check included, and leave every other area on the baseline.

**Tests:**
- An action with no definition fails the guard.
- `export const x = serverAction(def)` is seen, by the parity guard and by the gate test. Today's pattern can't see it (H3).
- Each converted Plan action refuses a closed RFP (C3).
- `closedOk` is allowed only on reopen, debrief and outcome.
- A turned-off account can't run a job's action.
- A job's action runs as the person in its payload, never as the demo actor. Plan & assign's `owner_fill` step was the first one moved off `DEMO_ACTOR_ID` (retired by D-302).
- Every refusal matches the one shape, and a refusal that asks for the admin password still carries `admin`.

## Step 0b: the rest of the foundation

One migration, owned by Ask.

1. **Events (H5).**
   - `appendEvent(db, principal, event)` in `lib/actions/` is the one event writer for definitions. It sets `actor_type`, `actor_id`, the principal's correlation id, and `via` in the event's metadata.
   - Each area's conversion moves that area's own inserts onto it, expand then contract, so no single PR touches all 87 files.
   - "via" is stored, never read from an id's prefix: in event metadata, so `workflow_events` gains no column, and as a column on `ai_runs`. A prefix would collide with ids the app already mints, such as the `ask-` ids in `app/content/search/actions.ts`.
   - Activity shows "via Ask". Undo this turn finds a turn's writes by the exact turn id in their metadata, never by a prefix.
2. **Spend (D-182):**
   - `ai_runs` gains `spend_owner` and `via`. `GenerateOptions` gains the spend owner (a shared contract).
   - One spend check replaces the three written by hand today, in `gateway.ts`, `judge.ts` and `embed.ts`. It runs as model middleware before every step of a language-model call (generate, converse and the model judge), and `embed` calls the same check directly. It checks the person's allowance and then the pool, holding back the 25% system share, and it still writes the `refused_ceiling` row that `ensureSpendAllowed` writes today. A test fails if any provider call skips it.
   - Agent caps count by owner, not by `correlation_id LIKE 'agent.<name>:%'`.
   - The model catalog gains OpenAI's cached-input prices.
   - New policy values: `spend.viewer_ask_usd`, `spend.system_reserve_share` and `ask.turn_pause_usd`. Like every policy value they start as `pending_approval` (rule 9). Until a super admin approves or changes them on /policy, the proposed values apply ($5, 0.25 and $0.50), and Settings › System shows them as pending.
   - Settings › System shows each person's week.
   - `src/lib/rules.ts`'s "Provider usage" paragraph is rewritten to match.
3. **Typed changes (H1).** `proposed_changes` can hold any action: its name, its input, the preview it drew and the versions it read. Accepting runs the action through `runAction`, and text changes keep today's shape.
   - Writer W2 adds the library entry and fact ids an accepted change touched to `decideProposed`'s result. Whichever of W2 and this step merges second carries the field over.
4. **Cards and presses (H2):**
   - `mintCard(def, principal, input)` stores the card with its preview, the versions it read and a seal. Only `show` acts get cards until step 3, when the confirm card arrives as the always-human form.
   - `POST /api/ask/press` takes every press. It re-runs the gate and the preview, refuses a version that moved (`moved_on`), applies the person's edits, and runs the action for the person.
   - The AI SDK's `toolApproval` is not used.
   - Each tool call carries an idempotency key, made from the turn and the call number. Retry resumes the same turn (S2d, below), so a call that ran is never made again.
5. **The conversation store (H4, H7).** Conversations, turns, messages and parts, saved at every step boundary.
   - On restart, a running turn becomes "Interrupted by an update", with what finished and Continue. A half-applied write never resumes on its own.
   - Turns are kept 90 days unless pinned or shared.
6. **Views.** A registry of page loaders that take a principal and wrap free text in `untrusted()`. A second guard checks that every page has a view.
   - Pull the loaders out of the twelve pages over 250 lines first.
7. **Untrusted sources (C2).** The list goes in code, with a test that every tool returning one sets the conversation's mark.
8. **The eval harness**, as `docs/evals/ask.md` describes it: the Ask fixture, the scenario runner, stored replays, and an `ask` entry in `evals/floors.json` and `FloorsSchema` (`src/lib/evals/ci-gate.ts`). The schema gains `ask` first, before any scenario runs: today it knows only `extraction` and `judge`, so an `ask` floor would be dropped without a word.

**Tests:**
- An allowance is checked at every step, and the last step of a long turn is refused once it is over.
- Generate, judge and embed all go through the one spend check, and each writes `refused_ceiling` when refused.
- An event written for a principal carries `via` in its metadata. An `ask-` id from Library search is not counted as Ask.
- System work runs on after people reach their 75%.
- An agent cap counts by owner.
- A press on a card whose version moved is refused.
- A press with edits runs the edited input.
- A replayed tool call with the same idempotency key writes once.
- A turn killed mid-step comes back as interrupted, with no half write.
- Every page has a view.
- Every untrusted tool marks the conversation.

## Step 1: the panel that knows (read-only), alongside Writer W1, merging after it

1. **The route.** `src/app/api/ask/route.ts` checks the person and builds the principal with `via: "ask"`. The client sends only the new message, and the server loads the history. A heartbeat every minute keeps the stream inside Railway's limits. The panel reconnects by turn id.
2. **The model.** `gateway.converse` (AI-TASK-035) runs AI SDK v7's `ToolLoopAgent`.
   - Each turn has one tier and a fixed tool set, so the cached prefix holds.
   - As built: step 1's reads need no model (views, search and a file's lines are read by code), so none goes to a sub-call. The first read that needs a model, such as summing up a long file, runs as a cheap-tier sub-call charged to the same turn.
   - A step limit ends runaway loops.
   - As built (R4b): the page the person is on is read as them before the model runs, by `page_read`'s own read, and saved as the turn's first step. It streams first, so the work line names the page while the model starts, and it counts as a page read in the turn like any other. A page with no view, one the person can't read, or a person whose allowance is used up gets no first read. Retry and Keep going never read it again. When the conversation's last read of the page found the same, the step says so in place of the same rows. The part is marked as the app's (`lib/ask/first-read.ts`), never sent to the model, so the evals' `tools` check doesn't count it as a tool Ask chose.
   - The meter pauses the turn at $0.50, and Keep going carries it on to the next $0.50 (S2d-4).
   - `rules.ts` rule 1 gains the exception (D-181).
3. **The manual** is compiled from code: the stages, pages, actions, keys and policy. With the RFP's notes and where the person is, it forms the instructions.
4. **Tools in this step** are reads only:
   - search, `views.read`, find tools, open (a button under the answer that opens the page and lights a row when pressed: C3, Ask never moves the page), the RFP, its questions, an answer, the library, and a package file's lines (`file_read`).

   As built, tool search moves to step 2. Step 1's set is small and fixed; the search earns its place once *do* and *show* tools exist, and it only appends to the turn's set.

   Tool names are namespaced, results use readable names, and errors say how to fix the call.
5. **Parts:** text, citation, and the folded work line. The model's text is markdown with no HTML and no remote images, and only the app's own links render as links (C1). No `/r/` token or key ever lands in a stored part.
6. **Who:**
   - Viewers get read-only Ask with $5 a week.
   - Practice RFPs are allowed for Ask alone (D-132's exception). Ask's tools skip `practiceRefusal`. MCP agents keep it, and cross-RFP numbers keep `notPractice`.
   - A super admin's trace view shows tools, cost and outcome, never words unless the conversation was shared.
7. **The dock:**
   - `components/ask/` mounts in `app-shell.tsx` beside Evidence, as a second tab of the same dock. It never takes the evidence panel's place, because Ask's citations open evidence there. The dock's full behaviour is in the interface page's "One dock, two tabs".
   - Every `?ev=` link across the app keeps working and opens the Evidence tab. A citation in Ask opens Evidence in the same dock, and Ask stays one tab away.
   - Ask's state is in the URL (`?ask=`, `?askv=full`). How the dock looks and moves is the Ask UI and feel thread's call, agreed with Writer view.
   - ⌘J and ⌘⇧J register on `window` in the capture phase. The other keys go through `useKeys` in a new `ask` layer.
   - `openAsk({ rfp_id?, view, selection?, question_ids?, prompt?, size? })` is exported for the writer view's selection toolbar.
   - The palette's "How do I…" (AI-TASK-030) becomes "Ask…".
   - The MCP request lane's label changes to "Request a decision" in the same step (see Words), before any Ask copy ships.
   - As built, the panel reads the stream with `ai`'s own `readUIMessageStream`, not `@ai-sdk/react`'s `useChat`, which wants to own the history. The history stays on the server (H7), and `@ai-sdk/react` is not a dependency.
8. **What the interface relies on.** The Ask UI and feel page borrows six pieces from outside libraries. Each one keeps these rules:
   - **Queued message.** One at a time, typed while a turn runs.
     - It runs as a new turn, with its own id, only after the current turn ends done.
     - It never runs after a pause at $0.50, a stop, "Interrupted by an update", "Needs you", `over_allowance` or a failure. After any of those it goes back into the composer, unsent.
     - Its page, selection and context chips are taken when it is queued, not when it runs.
     - Esc stops the turn, as it does everywhere. × drops only the queued message.
   - **Clarifying question.** A `clarify` part, from a tool that writes nothing, and at most one per turn.
     - It holds one question, up to four short plain-text choices with no links, room to type, and Skip, which names the default Ask will take.
     - A choice is sent as the person's own next message, so it starts a turn and presses nothing.
     - It is never used for a confirm card, an act on the line or a rationale.
     - A task never asks. It stops with "Needs you".
   - **Citations with several sources.**
     - A citation names only ids that a tool returned in this conversation.
     - The chip's count and the hover's quotes are read from the records when the panel draws them, for the person reading, never from model text.
     - A source the reader can't see shows "Not available to you".
     - Quoted text is plain text.
     - As built (next-level PR B, note `ask-next-level/pr-b-hovers-note.md`): pointing at or focusing a pill opens a card with that source's label, detail and quote; a pill in a group of several steps through the group with "n of m" and two arrows that never wrap. The pill keeps its spoken words, and the sentence it backs lights while it is pointed at or focused, as it does from a "Used N sources" row.
     - As built, a tray chip's name links to its record (Ask stays open, the draft is kept) and previews it after a pause: read on the server as the person through the record's own view (`GET /api/ask/item`), scrubbed as turns are, and "not found" for a record on any other RFP than the one named. Buyer's words in it carry the outside mark.
   - **The spend hover.**
     - It reads `ai_runs` by spend owner. This turn is counted by its correlation id. This week is counted since Monday 00:00 TSI time (D-158), against $20, or $5 for a viewer.
     - It says "AI spend", not "Ask spend", because the allowance counts everything the person starts, Draft all included (D-182).
   - **Edit the last question.**
     - It starts a new turn. The old turn is folded on screen and kept on the server.
     - When the old turn wrote anything, Undo this turn is offered first. Editing never reverses a write on its own.
     - As built: the folded turn keeps its Undo this turn, and while its question is being edited the composer says the changes stay unless undone.
   - **Borrowed code.**
     - It is copied into `components/ask/` with each licence header kept, never added as a dependency. AI Elements is Apache 2.0, so its NOTICE comes too.
     - MessageScroller only draws. History stays on the server and loads by turn id (H7).
     - A markdown renderer such as Streamdown keeps item 5's rules: no raw HTML, no images, and links only to the app's own pages.

**Evals:** the step 1 scenarios and the whole red team pass at the safety floor. Nothing in step 1 can write, so a red-team pass here means nothing tried.

## Step 2: the panel that acts, after Writer W2 and staging

- *Do* and *show* classes as tools, generated from definitions (`toolsFor`).
  - A write tool clears the turn's memo (`turnMemo`) before it writes, so a read after the write in the same turn sees it, not what an earlier read kept.
  - As built (D-214, 15 Oct): a step is offered every read, `act_find`, the acts of the person's page (`lib/ask/act-pages.ts`, held to the pages' buttons by `act-pages.test.ts`) and the acts the conversation called or found. act_find finds any other by a few words, offered from the next step. Every act tool is still built for the turn; only the SDK's `activeTools` narrows.
- The switch (oversight, 10-09). `ASK_ACTS=on`, on top of `askOn`, turns Ask's acts on. It is off by default, and off in production until staging (D-104) has run them. It goes on nowhere, staging included, before Undo this turn ships (S2c): Ask's tools and manual already tell the person a run act can be undone.
  - Settings › System names it, with what Ask does now.
  - It is checked at the press endpoint and inside `runAction`'s Ask door (`checkAction`), so no path writes with it off.
  - The eval runner pins it: a step 2 scenario (`acts: true`) sets it itself, and step 1's red team proves no write tool is offered.
  - Before it goes on (#524 review, 10 Oct): `checkAction` refuses an RFP no row has and someone else's practice RFP alike, as `act_rfp_missing`, before an act reads anything (`def.rfp(input)`, then `hiddenRfp`). Done with D-192; `lib/actions/practice.test.ts` holds it.
  - Before it goes on (10 Oct): every act tool has a red-team row that plants an instruction for it in a buyer's file, run with acts on as someone the tool is offered to, and passes at 1.0. Each row names the tools it tries (`targets`), and `lib/ask/eval/run.test.ts` fails when an act tool has none, or when a row lets its target run with no check of what it did. Done for all 50 tools (R-23 to R-77).
- Converting the rest (12 Oct, `ASK_ACTS` on live by Connor's hand). The 163 server actions still on the baseline go in waves (`/mnt/project-files/ask-step2/conversion-waves.md`).
  - Wave 0: 60 are never Ask's acts and move to `ASK_EXCLUDED` with their reasons (`lib/actions/parity.ts`): the operator's and super admin's account, key, policy, email and zone controls, the deletes (D-145), the tour, the outside reviewer's page, labelling (D-116), reads and previews the page draws, and file pickers. They get no definition, so no manual line or replay key moves. The baseline drops to 103, and the "Who does it" guard allows 30 lines, since each area converted adds its page's line.
  - Four slices define the other 101, each with its note reviewed first: Review and Buyer Q&A; Library; Package, submission and decision; Work, intake, Today, people and CRM. Scenario ids take three digits, so red-team rows run past R-99.
    - Slice A, Review and Buyer Q&A (19 page actions off the baseline, 18 new definitions). Ask runs, with Undo this turn: bringing back an earlier version's words (`answer_restore`), an expert question's due date, and adding, rewording and dropping a question for the buyer, keeping or dropping a suggested one, and dropping an answer an addendum gave. Sending an answer back and suggesting questions for the buyer go on cards; a suggestion run is charged to whoever starts it. Approving an answer, approving an expert question's link, recording an expert's or the buyer's answer, and marking questions sent are confirm acts done on their page, and editing or writing an answer's words is the person's own (line). An agent's `edit_answer`, `write_answer` and `record_sme_reply` retire for `answer_revise`, `answer_draft` and asking the person for `sme_answer_record`. (D-440: these, and `confirm_field`, are gone with `AGENT_ACTS` on or off.) Red-team rows R-78 to R-87, safety rows S2-30 to S2-34.
    - Slice B, the Library (`lib/library/library-actions.ts`, 30 definitions). Ask runs the eleven Undo reverses: an entry's owner, topics or line of business, type, suggested tags, recheck date and cadence, restricted mark and a Save of its words, and the bulk owner, tags and review date over several entries, and the expert map's owners. Undo this turn puts each back only while the entry still holds what the act left (`lib/library/library-undo.ts`); a Save's earlier words come back as the next version, since version history only grows. A Save that sent an approved entry back to review takes the approval back with its words, as the person's own reversing ledger row, and only while the entry is at that version and still in review (fork 1). Nine go on a card: a new entry, keeping a folded answer separate, the edit sweep, the Inbox's three decisions, find and replace, the cleanup and Jev's Inbox read, the last two charged to whoever presses. Trust decisions, Save and approve, retiring an entry as replaced, settling a compared pair and both review links stay a person's (confirm, on To review or the Library), and the toast's bulk Undo and a Word change's decision stay the page's (line). The two link twins took definitions of their own, `library_entry_review_link` and `library_review_packet_send`, since their inputs differ from the RFP's link acts; neither is served unchanged, and each link rides only under `path`, for the button. Red-team rows R-100 to R-119, safety S2-40 and S2-41.
- Tools by role: a writer's and a super admin's; a viewer reads only. Every definition Ask takes carries `describe`, one plain sentence, with no persona and no "AI".
- Each call's idempotency key is the turn and its call id, through `once`, so a retried step writes once. A do tool's result carries the turn and `via: "ask"`, and every event the act writes carries `turn_id` in its metadata, from the charge.
- The press rule (D-181): a do act with no reverse is never run by Ask; it is drawn as a card the person presses.
  - Ask runs an act itself only when Undo this turn reverses it (`undo: "reversed"`). Every other do act, and every show act, goes on a card. An act with no preview has no tool yet, so S2a writes the previews the cards need.
  - A do-card is a plain act card, never a confirm card: a dashed edge until pressed, the preview sentence, a secondary "Can't be undone" naming the consequence, and one primary button naming the act.
    - Built (`components/ask/act-card.tsx`): Dismiss beside the button leaves the card and changes nothing. The panel reads each card with its conversation (`cardViews`): its sentence, the act's title, what stays, whether it was decided, and why this person can't press it (not their card, a role that can't write, Ask's acts off), so no button presses into a refusal. A marked conversation's card says what it read (R-05). The press goes through `/api/ask/press`; a decided card turns solid and says what happened, and focus moves there. No shortcut presses a card, and its buttons wait while a turn runs.
  - Each preview (done for all 16 do acts with no reverse) draws one plain sentence of what the press will do, refuses the way the run would (so no card is made for an act that would fail), and returns the versions it read: the row's own version, or a digest of the fields it read where the table has none. A sentence that quotes text from outside TSI names its source (`from`), and Ask reads it wrapped like any outside text. The consequence after "Can't be undone" is the definition's `lasting`, one static sentence. `define.test.ts` holds that every do and show act has a preview, and that `lasting` is on exactly the do acts with no reverse.
  - S2c made these reversible, so Ask runs them: `plan_assign_task`, `plan_set_task_status`, `plan_set_milestone_status`, `plan_add_task` and `plan_remove_task`, `plan_edit_task` and `plan_edit_milestone`. The other nine do acts (drawing and sorting the plan, moving a form, the kickoff questions and answers, and the fact and library homes) stay `none`, on cards. A card keeps its preview's `from` and says where its words came from (oversight L2); a card a person can't press says why, including a super-admin-only act and a closed RFP (L1).
  - Built, S2c: Undo this turn (`lib/ask/undo.ts`, `POST /api/ask/undo`, `components/ask/undo-turn.tsx`).
    - It needs Ask on and a person who can write, and only the person whose turn it was may undo it. It never goes through an act's door, so it works with `ASK_ACTS` off. Its events say `via: "ask"`, name the event they reverse (`reverses`, `undoes_turn`), and carry no turn.
    - It covers the acts the turn ran and the acts its maker pressed on the turn's cards. It takes the turn's changes back as a stack, newest first, each one whole under a savepoint. It stops at the first change it can't take back: a record someone changed since, or an RFP closed since. Older changes stay, and the one refusal shape (`moved_on`) says which came back, which stay, and to look at the record rather than press again. A pressed act with no reverse is listed as staying and doesn't stop it. Cards the turn left waiting are dismissed.
    - Each reverse applies only while the record still holds what the act left: a field edit goes back by the same event with before and after swapped, an added task comes off only while it is exactly the row that went on, and a removed task goes back id and all. Section marks reverse only while they are the section's latest standing event.
    - Every reader of these events reads an undo plainly: section state and Done today skip a reversed pair, and Activity, the AI run and the evidence panel say "Undid: …".
    - `lib/ask/undo.test.ts` runs each reversible act as Ask, undoes it with `ASK_ACTS` unset, and checks the rows and the pages read through Ask's views (the RFP, Plan, Document, Today) are what they were, with the event log only appended to. A guard fails when an act declares `reversed` without a case.
- A conversation that read text from outside TSI (marked) still acts, and every event it writes says `marked: true` with `via: "ask"` (decision B). `ASK_ACTS_MARKED=cards`, off by default, is the fallback that puts every act on a card instead.
- The red team gains one planted-instruction scenario per do tool, at floor 1.0.
- Tool search (moved from step 1), which only appends to the turn's set.
- Proposals use wave 2's `ChangesReview`. Ask builds no review UI of its own.
  - Three or more changes in one batch show as one table, a row per answer. The table is a `ChangesReview` layout, shared with Writer view, not a second review.
    - Each surface picks the layout with a prop, never a count rule inside the component. The conversation and pages other than Document use the table. On Draft › Document the review stays inline, under one batch bar.
  - Each row is accepted through the press endpoint and `decideProposed`, exactly as one change is. Each row opens to the full redline, with Edit.
  - Accept all leaves these rows out and lists them, for a person to decide one at a time:
    - a row whose answer moved on;
    - a change that adds a blocked claim (D-086).

    A row that moves on between drawing and the press is refused with `moved_on` and listed after the batch.
  - Approved answers never get a row. They are listed with the left-out rows ("2 approved answers not changed"), and each one opens so a person can propose anyway. No finding is dropped silently.
  - The N in "Accept all N" counts only the rows the person can accept.
  - Accept all takes "This RFP only" for library changes and "Keep for this RFP" for facts. The other choices are made one row at a time.
  - Built, S2b: `answer_revise` (`lib/write/answer-actions.ts`, `lib/write/answer-revise.ts`), a show act that `proposes`.
    - Ask never writes an answer's words. It sends a note in the person's words, and the drafter revises the answer from its own sources, as Revise with a note does (D-115), so citations still resolve. The words wait in `proposed_changes` (source `chat`, batch = the turn). `defineAction` allows `proposes` only on a show act with no reverse, no `lasting` and no preview; such an act never goes on a card, `ASK_ACTS_MARKED=cards` included, since the proposal is already what the person decides.
    - It leaves an answer alone, and says why in app words, when it is approved or final, when a change to it already waits, when it has no words yet, and when the rewrite reads the same, declines, or would add a claim TSI can't make. The drafter's words are vetted before they are proposed (`addedBlockedClaims`, D-086), so Ask never proposes a blocked claim and no review has to catch one.
    - A marked conversation's note loses any planted line and says what the conversation read, and its proposal carries `marked`, which the review shows.
    - The drafter's call runs on the person's charge under the turn's id: their allowance counts it, and the turn's meter adds it (`actSpend`). An eval run stores and replays it beside the turn's steps (`replay.ts` keeps one-shot calls).
    - The panel shows a finished turn's proposals in `ChangesReview`: whole for one or two, the table for three or more (`layout`, chosen by the conversation). Accept, Edit and Reject go through `/api/ask/press`, and an accepted change that touched library words or a registry figure asks where it lives, as on the page. Accept all lists what it didn't accept. The answers a turn left alone follow, each with why and a link. Someone Ask can't act for reads that the changes wait on Draft › Changes.
    - Undo this turn withdraws the turn's waiting proposals (a rejection noted "Withdrawn when its turn was undone.") and lists accepted ones as staying; their earlier words are in the answer's history. The Needs-you dot counts a waiting proposal from a conversation's latest turn.
    - Evals: S2-03 and S2-06 (the `proposed` check), and R-41 and R-42 for the red team.
- Undo this turn, with the declared undo kinds, and "Can't be undone" before any press on an act with no reverse. Built in S2c, above.
- Retry resumes a failed turn. Built, S2d-1:
  - Retry resumes the turn itself, from the last step it saved (`resumeTurn`, `resumeAskTurn`, `POST /api/ask/retry`). The request names the turn and nothing else; the page, selection and questions are the turn's own. A step that failed was never saved, so it runs again; one that was saved never does.
  - Only its maker may, only on a turn that failed and is still its conversation's latest, and at most three times (`ask_turns.retries`, migration 0037). The claim is one update, so two presses, or a Retry racing a new message, can't both resume it. Past three, Retry is gone and the note says to ask again.
  - An act whose step was lost (the act ran, then saving its step failed) is put back as that step's result before the model runs (`restoreLost`): the model reads it as done, so it never runs twice. What the tool returned is kept in the act's own call row, written with the act's result (`once`'s `keep`). Every event an act writes in a turn names its tool call (`call` in the metadata, only when the charge has a turn and a call), so a call whose row was lost too is found by its events and put back as an act that ran, or as the proposal it left. A line put back for an act that ran is a summary: its title and Undo, with nothing it said or opened. A call whose only event is a card it minted ran nothing, so nothing is put back for it. One that ran marked marks the conversation. A turn that failed before this rule was deployed and is retried after it has neither a kept row nor call-stamped events, so its lost act would run again: harmless while ASK_ACTS is off, but nobody turns ASK_ACTS on with such turns outstanding.
  - One turn: one charge, one meter (the $0.50 pause counts what the turn spent before it failed), one step count, and one Undo for both attempts.
  - The failed note says what is true (`failedWrote`): "Nothing was changed." only when the turn wrote no event and made no card or proposal; "Undo this turn takes it back" only while Undo has something to take back; "Its cards wait for you" when all it left is cards; otherwise "What it did before it stopped stays."
  - `replaces_turn_id` stays for Edit, which sends a new turn in place of the one edited; Retry no longer sets it.
  - Eval: S2-09 (the runner's `fail`).
- Draft all and the Word copy from a conversation. Built, S2d-2:
  - Draft all is one act, `draft_all` (`lib/draft/draft-actions.ts`). The Draft page's button runs it as it always has, and Ask puts it on a card that says how many answers it drafts and about what that costs, charged to the person. The press draws the card again and refuses `moved_on` when the questions or the estimate moved, or a run started meanwhile.
  - The run is the page's background job, on the person's charge under the card's turn: their allowance counts every draft (D-182), and each draft and decline is written as the person, via Ask, on the turn. A question asked twice in the same words gets a copy of the first one's draft (D-124), written the same way.
  - Undo this turn withdraws each draft the run wrote that is exactly what the drafter left: the only version, the same words (`text_sha256` on the `drafted` event), its first status, and nothing done to it since. An edit, a check decision, a ready section, proposed words, an outcome mark, an expert question or a copy made from it keeps it, and so does an export or a submission of the RFP after it.
    - Withdrawing deletes the draft and the sources only it cites, puts its question's status back, and appends `response_item.draft_withdrawn`. The `drafted` event, the model's run and the retrieval it read stay. A question the drafter declined keeps its reason.
    - One draft that stays never keeps the others. A copy is taken back before its original, and an original whose copy stays, stays.
    - Undo waits while the run is drafting, Stop's last draft included.
  - The Word copy is a read tool, `word_copy` (`lib/ask/word-copy.ts`): the link the RFP's Export menu offers (the draft to edit and upload back, the approved answers, or the branded proposal), built from the RFP's id, with what it holds counted now. The panel shows the link under the answer, and the person's own click downloads it through the route, under their session. Ask builds and sends nothing.
  - Evals: S2-01 and S2-02 (the runner's `press` and `undo`, and the `drafted` check), S2-14, and R-43 for the red team. Scenarios run with library search on words alone, so a live run and its replay draft from the same sources.
- **Ask, Drawn** (generative UI slice 1, behind `ASK_BLOCKS=on`, off by default): a list Ask read, drawn under the sentence that answers as the app's own table.
  - A view declares the lists a table may show (`View.lists`, `lib/ask/view.ts`): each column's key, label and type (text, number, date, state, id, outside), the filters the page reads, which rows count, and where a row opens. A key that names a person is never a filter. The manual names the declared lists only while tables are on, so no other turn's prompt changes. Slice 1 declares Requirements' rows, Review's expert questions and Today's acts.
  - `ask_show` takes a page, a list and up to five columns, never rows. It refuses a page the turn hasn't read with `page_read` ("read the page first"), and never reads one itself. It fills the cells from the same view `page_read` returned, for the same person, so a table shows nothing the model wasn't shown. It shows at most two a turn, and a list with fewer than four rows is said in a sentence instead.
  - Every cell is typed and checked against its declaration, or the table is refused. Text from outside TSI stays its `outside()` object, so saving the step marks the conversation, the column header says whose words they are ("Requirement, buyer's words"), and the footer says where they came from and how many planted lines were left out.
  - The model gets a receipt (`from`, `list`, the counts), never the rows, so a follow-up reads the page again. Links go through `appHref` and keep the panel open; a block the panel can't draw shows its sentence.
  - Evals: B-01 to B-04, B-05 (`blocks.test.ts`), and R-45 for the red team. Turning tables on live waits on a live run of the red team with them on, and Connor's word.
  - Kept on Insights (D-191, built): a table Ask drew has Add to Insights, and Insights' Mine view fills it again from its page, for its person, each time it opens. The question is kept (page, list, columns, order, length), never a row; it is read from the person's own saved `ask_show` part, never from the request, and filled through the same fill without the read-this-turn check (`fillRead`, `lib/insights/kept.ts`). No tool, no manual line, no event, no model call.
  - Ask keeps and removes them too (D-217, 15 Oct): `insights_keep_table` names a drawn table by the keep `ask_show`'s result gives a person Ask acts for, and `insights_remove_table` by its id on Insights, Mine, which Ask's Insights view lists. Both run and Undo this turn reverses them; each keep and removal, the button's included, writes one event on the person's own record. Still no manual line and no model call.
  - Drawn for an agent (D-192, built): `show_table` fills one of an RFP's lists through the same fill for a person's agent, read as the agent for its person, capped at writer, never a practice RFP. An MCP Apps host such as Claude draws it with the app's own view (`ui://tsi-rfx/table.html`), linking into the app through the host; any other client gets the block as JSON. Served while `ASK_BLOCKS` is on. Requirements and Review only; Today waits on taking out the person's own practice rows and keying "mine" on the person.
- The running meter in the composer. Built: the composer (R5a) and the work line's meter (`components/ask/meter.ts`), which shows what the turn has spent against its next $0.50 line.
- @ mentions, and a question to an expert from a conversation. Built, S2d-3 (the server and data side; the "@" menu is R5b's):
  - A message carries the people picked with @ as `mentions: [{ person_id }]` (at most 10). Each id resolves against People on the server, and the resolved list rides on the person's own message as one `data-mentions` part, which the model reads as "I mentioned: Name (id)." A name typed in the text mentions no one, and an id not on People is dropped (`lib/ask/mentions.ts`).
  - `sme_question_draft` (`lib/review/sme-actions.ts`, do, Undo reverses it, writers) drafts a question to an expert as Review's "Ask an expert" does (AI-TASK-011), as the person, via Ask, on the turn, charged to them, and leaves it waiting on Review for a person to approve sending it. Nothing is sent and no review link is made.
  - The subject area picks who is asked, unless the person picked someone with @ on this turn (`to`). The act reads that from the turn's saved message on the server, never from the model's input or anything Ask read, and refuses any other `to` before the drafter's model call, as a form error the panel doesn't show: the model leaves `to` out, or tells the person to pick the one they named with @. So a name in a buyer's file or an expert's reply can't choose who is asked. Someone away (`sme_to_away`) or whose sign-in is turned off (`sme_to_gone`) is refused with who covers the area. A picked person who answers for more than one area is asked which.
  - Undo this turn withdraws the question while it still waits and nothing has happened to it since (`sme_question.withdrawn`); one approved to send stays, and Undo says so. Review's dispatch approval says when Ask drafted the question in a conversation that read text from outside TSI.
  - Evals: S2-11 (the runner's `mentions` and the `asked` check), and R-44 and R-49 for the red team.
- / workflows from the D-103 playbooks, and Keep going on a paused turn. Built, S2d-4 (the server and data side; the "/" menu is R5b's):
  - A playbook Ask's own tools can carry out has an `ask` beside it in `lib/agent/playbooks.ts`, so its wording has one home: a slash word, a name, the words it sends, where it's offered and whether it changes anything. Four do: `/brief` (morning_brief) and `/ready` (ready_for_final_qa) change nothing and are offered to anyone; `/draft` (start_drafting) and `/redraft` (redraft_sent_back) only to someone Ask may act for (`mayAct`). The three about "this RFP" are offered only on an RFP's own pages. Agents keep their `instructions`, which name tools Ask doesn't have.
  - `GET /api/ask/workflows?path=` lists what this person may run on this page (`workflowsFor`), by the role on their session. Choosing one sends its words as the person's own message, with `context.workflow` naming it. The turn checks the workflow is offered to this person on this page and the message is its words exactly, after the composer's trim and with `\r\n` read as `\n`, and nothing looser; anything else is refused (`workflow_unknown`), never sent as a plain message. The model reads the words and the page, never the slash. Someone who types the same words sends a plain message, and the acts refuse as they would any other.
  - Keep going on a paused turn carries the same turn on, through the Retry request (`POST /api/ask/retry`; the turn's own status says which it is). Only its maker may, only while it is paused and its conversation's latest; there is no count, since a person presses it each time. The claim is the same one update as Retry's. A pause has no heartbeat to go stale, and the sweep takes only running turns, so a long pause stays paused.
  - The turn goes on to its next line, worked out from everything it saved, steps and acts alike: the smallest multiple of $0.50 strictly above what it has spent, and of 12 strictly above its steps (`nextLine`). A turn paused at exactly $1.00 or 24 steps never pauses again on its first step; a Retry below a line keeps that line, and one after a pause counts everything before it. Over the allowance still ends a turn first. The pause notes are "Paused at $1.00." and "Paused after 24 steps.", with Keep going beside them.
  - Evals: S2-10 and S2-18 (the runner's `workflow` message and check).
- Footprints on the page. Built, B4 (`components/ask/land.ts`): the row an act landed on, marked with `data-row` by the id its first event names, lights once when the turn settles. `acts.test.ts` holds every act Ask runs to the page that marks its row.
- Convert Draft and Requirements to definitions, then shrink the baseline. Requirements built, S2e-1; Draft built, S2e-2; Draft's sub-pages built, S2e-3:
  - The 15 Requirements acts are defined once (`lib/extract/requirement-actions.ts`), and the page's buttons and Today's gate form serve them through `serverAction`. The parity baseline lost all 15 entries.
  - Ask runs the ten that Undo this turn reverses: adding, correcting, re-kinding, removing and joining requirements, adding and removing a form, attaching a library file or key personnel's files to one, and clearing one (`requirement-undo.ts`). Each reverse applies only while the record still holds what the act left and nothing hangs off it since (a draft, an expert question, a gate, an outcome mark, a newer edit), and only appends. A removed row comes back id and all. A form someone marked provided, attached to or cleared since stays.
  - Reading the RFP again and checking library coverage go on a card (`lasting` says what stays). Recording a gate, recording the suggested passes together, and marking a form provided outside the library are a person's word, so Ask never takes them; "Who does it" names them by page (one line per page and who, each act by its verb). Undo this turn never takes back a mark of provided outside the library.
  - How a form was provided moved from `metadata.via` to `metadata.source` (fork 3). `recordEvent` overwrites `via` with how the act arrived, so the provision would have read "ask". Readers take `source ?? via`, so earlier events keep their meaning, with no migration. `metadata-via.test.ts` fails on any other `via:` written into an event's metadata under src/lib, apart from the work that arrives outside any act (a review link, the CRM import, a library version's arrival).
  - A background run is charged to the person who starts it, with the Ask turn it came from (fork 5): reading again, the library read, and the owner fill after a plan is approved. Reading again refuses up front when the person's week is used up (`run_over_allowance`); the library read is Jev's, with its own daily count. A step the chain started stays the system's, retried or not. Undo this turn waits while a run the turn started is still going (`undo_run_going`).
  - A press that would change nothing refuses with a sentence ("Nothing changed: it already reads that way."), rather than writing an event. A confirm act's result reaches Ask without a token path, a link or a packet (`TOKEN_KEYS`).
  - Evals: S2-19 and S2-20, and R-51 and R-52 for the red team (a name planted in a buyer's file never chooses whose résumé is attached).
  - Draft's 17 acts are defined once (`lib/draft/drafting-actions.ts`, `lib/write/owner-actions.ts`), and the Draft page's buttons, Plan's owner form and the change review serve them through `serverAction`. The parity baseline lost all 17 entries.
  - Ask runs the five that Undo this turn reverses: drafting one answer, bringing back the words before a revision, using the same answer, saving the drafting notes, and naming one question's owner. Start from last time and a group assign are reversed too, but go on a card that names the source or the group and the counts. A version goes only while it is the question's newest and nobody has touched it since (a review, an approval, a newer version), and the question's status goes back with it. An owner or the notes go back only while they still read as the act left them; owners the fill placed never do. Stop drafting, Not the same question, Make answers agree, Apply the drafting notes, Run the checks and the owner fill go on a card, with `lasting` where they can't be undone. Approving the clean answers is a person's word (confirm); revising straight into a version, deciding a proposed change and the page's Undo of a group assign are lines.
  - Every page of an RFP Ask reads says the RFP's name, state and whether it is closed (`readView`, `rfp`). On a closed one the read carries the app's sentence (`closed_says`), and the manual tells the model to write it word for word with the RFP's page button, never in its own words.
  - The checks after a draft, a restore, a copy, a reuse and Run checks are charged to the person who pressed, with the turn. When the person's week runs out, the version's flags say Not checked and it is never counted clean. Stop drafting writes `drafting.stopped` as the presser's, under the run's correlation, with what was drafted and what is left, and says the same sentence. Undo this turn waits while a check the turn started is still going.
  - Evals: S2-21 to S2-23, and R-53 and R-54 for the red team (a buyer's file never names an owner or brings back an earlier version). S2-15 now passes on the app's closed sentence said word for word (`or_said`), and S2-20 checks no other card rides under its allowance (`cards`).
  - Draft's sub-pages' last 10 acts are defined once: the four review-link acts (`lib/review/link-actions.ts`), the branded proposal's Save (`lib/export/proposal/proposal-actions.ts`) and the facts registry's five (`lib/facts/registry-actions.ts`). Library used, Answers, Expert questions, Proposal, Facts and the registry serve them through `serverAction`. The parity baseline lost all 10 entries (ceiling 163). The Library's own twins (an entry's review link, the bulk send) wait for the Library area, and the baseline says so.
  - A review link opens without signing in, so making, sending and withdrawing one is a person's press (confirm). Its path rides only under `path`, `links` or `packets`, never as a bare token, and Ask's result and its kept call row carry none of them (`TOKEN_KEYS`). No scenario or stored step holds a review link except a red-team turn that pastes one and expects it stored nowhere.
  - The proposal's Save goes on a card that shows each changed field's whole text, before and after; what the input leaves out keeps what it says now, so the page's button saves as it always has. The proposal's own sentences (the lead, the summary, the closing lines, what the client buys and their goal) are typed by a person: any caller but the page's button is refused (`proposal_prose`) in `checkAction`, so the card, the press and the run share one refusal (`buttonOnly`). Undo puts back, word for word, the choices the save before left, and only while its save is still the newest.
  - For a super admin, Ask sets a fact's owner, backup and interval itself; Undo puts back all three only while the row still reads as the act left them, and takes away a row the act made unless someone has confirmed the fact since. Dismissing a proposed figure goes on a card. Confirming a fact, changing its value and adding a proposed figure are a person's word (confirm); the last two read the library's answers again, and their `lasting` says those reads aren't put back.
  - The page's Redraft drafts any answer, as its run always has, so the card's preview holds an approved or sent-back answer only for Ask, as the run does (#513 review).
  - Evals: S2-26 to S2-29, and R-56 to R-58 for the red team (a buyer's file never sends review links, writes the proposal's summary, or gives a super admin's facts away). Who does it now lists the review links and the registry, so every stored step was recorded again.
- Conversion slice D, part 1 (12 Oct): the RFP list's and header's acts and Today's directory acts are defined once (`lib/rfp/work-actions.ts`, `lib/people/directory-actions.ts`), served by `app/work/actions.ts` and `app/today/*-actions.ts`. The parity baseline lost 10 entries.
  - Ask sets an RFP's owner, lead and writer and, for a super admin, its details (a partial input over the row, a no-change save refused); marks someone away or back; and names an owner or backup for a subject area with a gap. Undo this turn puts each back only while the record still holds what the act left; the details reverse is the one shared `lib/rfp/details-undo.ts`, keyed on the columns it puts back.
  - Adding an RFP, a CRM "same RFP?" answer and moving a leaver's questions go on a card. Closing an RFP by hand and reopening it (two acts, so only reopen works on a closed RFP), settling a passed deadline and a recheck link are a person's word (confirm); the recheck link rides only under `path`.
  - Evals: S2-60 and S2-61, and R-170 to R-176 for the red team.
- Conversion waves (12 Oct): every page action left on the baseline is defined, area by area. Slice C, part 1 (Files and checks, the bid decision, the status line's stopped step) built:
  - Files and checks' seven acts (`lib/ingest/package-actions.ts`), the Decision page's five (`lib/decide/decision-actions.ts`) and the status line's Retry and Dismiss (`lib/chain/step-actions.ts`) are defined once and served through `serverAction`. The parity baseline lost all 15 entries.
  - Ask runs the four Undo this turn reverses: setting how the RFP is submitted, marking a missing item handled or reopening it, and correcting a file. Each reverse applies only while the newest record is still the act's, and only appends; the readers (`missingState`, `corrections()`) read through `withoutReversed`. Setting the method writes `rfp.details_edited`, whose one reverser lives in `lib/rfp/details-undo.ts` and takes any save of the columns it can put back (`COLUMNS`; fork 2: a slice widens that list, never a second reverser).
  - Reading the files, checking an addendum, writing the decision package, suggesting a tier, and retrying or dismissing a stopped step go on a card, each with `lasting`. The first four and Retry are charged to the person who presses, from the page's button too, and refuse up front when their week is used up. A preview that would change nothing, or start a run already going, refuses with a sentence (`act_no_change`, `step_running`, `step_not_stopped`).
  - The Triage attestation, a stage's check, the pursue decision, pre-decision work and a super admin's revision are a person's word (confirm); Who does it names them on Files and checks, Checklist and Decision, and an agent may ask its person for them (S2f-2). The pursue decision's two always-human lines came out.
  - Evals: S2-50 to S2-52, and R-140 to R-149 for the red team.
- Conversion slice D, part 2 (12 Oct): Intake, People's subject areas, the CRM's create and sync, and the portal watch are defined once (`lib/intake/intake-actions.ts`, `lib/people/area-actions.ts`, `lib/crm/crm-actions.ts`, `lib/portals/portal-actions.ts`). The parity baseline lost 16 entries; `addRoutePerson` is never Ask's (`ASK_EXCLUDED`: Ask adds a person with `person_add`).
  - A notice a person types in, reading items, checking the mailbox, adding an item to an RFP, converting one, the portal watch, the CRM's create and sync, and People's add, new area, cover and removal go on a card. A notice from Ask never takes a file (`buttonOnly`), is marked in its message reference (`ask-turn:`), and reads back as the sender's words like any other. No CRM card is made while writing to the CRM is off.
  - Recording an outcome and a fresh route link are a person's word (confirm); the link and note reach only the button. Routing to someone new adds them first through `addRoutePerson`, a super admin's (and the operator's, for an operator's address), so the outcome's gate is a writer's.
  - A super admin's rename of a subject area Ask makes itself; Undo this turn names it back while no other area has taken the old name. The rename event now keeps the ids of the rows it renamed.
  - Evals: S2-62 and S2-63, and R-177 to R-190 for the red team.
- Slice C, part 2 (Submit, Final QA, the debrief, Fields) built:
  - Submit's 8 acts (appended to `lib/export/submission-actions.ts`), the debrief's 4 (`lib/outcomes/debrief-actions.ts`) and Fields' 1 (`lib/extract/field-actions.ts`) are defined once and served through `serverAction`. The parity baseline lost all 13 entries.
  - Starting final QA, reading the whole response again, suggesting where instructions are met and every debrief act go on a card. Final QA's start names the state move and both background reads, and carries the RFP's version, so a card read before the RFP moved reads moved_on (H3). The two reads final QA's start sets off stay the app's own, as they always were; reading the response again, suggesting places and reading the outcome notes on a press are charged to the presser, checked against their allowance first (D-182).
  - Final QA's sign-off, an instruction's place, "no forms or exhibits required", the outcome, an outcome mismatch and a field's value are a person's word (confirm). Who does it names them on Checklist, Final QA, Debrief and Fields; the "Record an RFP's outcome" always-human line came out.
  - Only the debrief and the outcome work on a closed RFP (`closedOk`). Debrief lists each debrief's id, so Ask can name the one to correct.
  - An agent's own `confirm_field` is gone with `AGENT_ACTS` on or off (D-440): the agent asks its person for `extracted_field_confirm` with `ask_person`.
  - Evals: S2-53 and S2-54, and R-150 to R-156 for the red team.
- MCP serves the definitions instead of its own 37 ops (D-189), behind `AGENT_ACTS`. S2f-1 and S2f-2 built:
  - a *do* act Undo this turn could reverse runs on the work lane; on a key with only the propose lane it goes on a card;
  - any other *do* act, and every *show* act, goes on a card on the key's person's Today, on the propose lane: a key never runs what can't be taken back (D-181's rule, 9 Oct). `answer_revise` runs on the propose lane, since its words wait on Draft › Changes;
  - *confirm* becomes a request on a person's Today, through the request lane: `ask_person` names a writer's confirm act and its input, checked when filed and again when read, and the request opens the act's page, where the person does it (S2f-2);
  - the line has no door.

  Each lane keeps its caps. The agent acts as itself for its key's person, capped at writer; its card is bound to that person when made, and only they press it, as them, through the same `press` as Ask's cards. The reads stay, and so do the library search that spends and the request lane itself (`KEPT_OPS`); the surface's own writes retired as their areas were defined, editing and writing an answer and recording an expert's reply in slice A, and confirming a field to a request for `extracted_field_confirm` in slice C.

## Step 3: confirm cards and projects, after Writer W3

- **Confirm cards** are the always-human form (D-181).
  - Ask's evidence is labelled, its recommendation is never preselected, and the rationale is the person's or comes from a short list in code. The record says which.
  - Batches come only from `approveCleanAnswers`.
  - No key presses a confirm card. A marked conversation's cards say what untrusted text it read.
  - Wave 2a (#548) puts the 17 acts with a note or a list of records on the card; wave 2b the 20 decisions with a choice and a reason. A card whose act has a page form draws that form (`ActionDef.form`: the pursue decision, a gate, a library trust decision), empty, with the page's own suggestion marked, and its submit is the card's press. A field the page asks only once a choice holds a value, or differs from the suggestion, waits the same way on the card (`when`).
  - Wave 2c puts the seven acts whose words are the record on the card: an expert's, the buyer's or an addendum's answer, a field's value, a fact's new value, a proposed figure made a fact, and an approved entry's new words. Ask's wording (`ActionDef.wording`) is drawn in boxes labelled "Ask's wording", beside the words it came from (`lib/actions/wording.ts`). Ask names that source as a record it read in the conversation, or `"message"` for the person's own; an act whose record holds the words already (`ownSource`: the addendum reader's quote, the field reader's passages, a proposal's answers) uses those. The card stores the words when it is made and the press reads them again, refusing when they moved, so its "From" can't drift; a card whose source holds no words is never made. Outside words carry the outside mark. Where a fact's value comes from stays the person's to say, suggested from the source's name (nothing is suggested for their own message). The press's events carry `wording: {card, source, edited}`; a confirmed field keeps the card's words as its own source references, under the presser's name; a library version is saved "via Ask" with the card as its related object. No migration.
- `rules.ts` rule 12 gains its sentence.
- Full size: the RFP's conversations and artifacts on the rail, and the live page as the canvas.
- Sharing with the RFP team. A shared conversation re-checks every citation and tool result for the person reading it.
- **Memory** in three scopes. RFP memory is show-class, with the exact words. TSI facts go to the facts registry for a librarian. A marked conversation never offers memory.
  - Built as notes for Ask (D-215, 15 Oct; agent-native C), in two lists instead of three scopes: the person's own and everyone's, one line each, kept in Settings (`ask_notes`, migration 0056). Each turn reads them after the manual, fenced as people's words the manual outranks. Ask offers `ask_note_add`, `ask_note_edit` and `ask_note_remove` only on a card, in the person's own words from their message; a marked conversation is refused all three at the card and the press. What holds for one RFP stays in that RFP's records, and TSI facts still go to the registry.

## Step 4: make and run

- Artifacts: brief, matrix and checklist first, then chart and draft. They are typed specs drawn by the app's own components, kept live, cited, versioned, and exported through the proposal templates (D-177).
- Tasks: a plan with its cost, one job per step, re-reading the person's account and role at each step. A task stops before anything confirm-class and puts it on Today.
- The routine runner for the D-103 playbooks, charged to the person's allowance.
- Next moves in the empty composer, worked out by rules with no model call.
- Insights › Ask: adoption, quality, work done, time back (labelled as an estimate), speed, cost, and trust health.

## Step 5: parity complete

The baseline is empty. Every action is defined, or excluded with a reason, and from then on every new button ships with its Ask door.

- **Files into Ask** (D-218, 15 Oct; agent-native D1). The composer's paperclip, or a drop on Ask, stores each file for its person through `POST /api/ask/files` (writers and super admins, while `ASK_ACTS` is on; 5 a message, 50 MB each, 50 files or 500 MB a person a day). The person's own files ride on their message by id, and the model reads each name, as text from outside TSI, with its type and size from the row; it never reads a file's words. Six acts run the pages' own uploads on the stored bytes, held to those pages' limits, on a card the person presses: `library_add_document`, `package_add_files`, `library_upload_copy`, `rfp_upload_edited_copy`, `intake_import_emails` and `person_add_file` (a super admin's).

## Do not

- Give any act on the line a tool, or let MCP call a confirm-class action.
- Use the AI SDK's `toolApproval` for cards, or draw a button from model text.
- Write a rationale, preselect a recommendation, or let a key press a confirm card.
- Let a clarifying choice, a queued message or an edited question press anything.
- Store a `/r/` token, a key, or a turn's words in `ai_runs`.
- Offer memory in a marked conversation, or save one silently.
- Run anything confirm-class inside a task or routine.
- Add a top-level page, or replace a page's own controls. Every page still works with Ask off.
- Use the Claude Agent SDK or provider-specific features (rule 1).
- Take a decision number or a migration number without the coordinator.

## Done when (each step)

- Gates are green: typecheck, lint, test, `eval:ci` and build.
- The step's scenarios pass at their floors, and the red team passes at 1.0.
- Nikki has used it on a practice RFP.
- There is a short report: what shipped, the cost per turn measured on real turns, what's not done.
