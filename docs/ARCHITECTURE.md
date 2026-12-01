# Architecture

The module map: what each directory under `src/` holds. Read it when you need to find where something lives.

```
src/lib/
  domain/        schema, enums, db, transactions, and the one writer for the record: `events.ts` (`recordEvent`), the only place a workflow_events row is inserted
  ai-gateway/    generate (Vercel AI SDK, generateObject), judge (TypeSafe "Jev" + LLM fallback), spend ceilings, cost telemetry
  chain/         the background job queue (claims, retries, recovery after a restart), the extraction chain
  proc/          `runGuardedChild`: a child process with a time limit per page, a total time limit and a memory limit (scanned-page reading and the public copy both run in one)
  intake/        mailbox import, AI-TASK-001 classification, triage, review outcomes, convert or add to an RFP
  ingest/        package upload and inventory, PDF/DOCX/XLSX text with locators -> document_chunks; every file cut into passages with the buyer's numbers and a coverage count -> document_passages, document_reads (`passages/`, parsing step 1)
  extract/       AI tasks 003, 005 (metadata, gates); requirements read on passages by 036 (what each passage is, by id) and 037 (a second read of the questions), rows copied verbatim from the passage, every passage accounted for -> requirements, requirement_reads (D-195); 004 reads addenda only
  decide/        AI tasks 006, 007, 008; bid decision, tier assignment, pre-decision auth, plan
  retrieve/      FTS5 + embeddings over content_items, passages, facts registry; two-phase retrieval -> retrieval_snapshots
  draft/         AI task 009 from a frozen snapshot; confidence profile; sources; notes; the closed-RFP refusal
  write/         the Write panel: batch drafting, checks on every version, clean approve, question owners, citations
  comments/      comments on an answer's words (D-204): threads, their acts, where their words are now
  changes/       proposed changes (D-178): one store and one redline for Word, notes, the consistency pass and Ask
  governance/    pure TS: number check (flag mode), D3 language, trust status, promise expansion; judge consumers
  review/        response states, SME questions (011), dispatch approval, review links, expert links and document reviews, risk triage
  forms/         the forms work list (D-412): where each form stands (`form-work.ts`), its place and pages in the RFP (`form-place.ts`), a send to one expert to fill in and take back (`form-send.ts`), the form's own pages cut from the file (`form-pages.ts`, pdf-lib), and the acts (`form-actions.ts`)
  library/       library browse, trust decisions, Inbox, rechecks, cleanup, bulk changes, labels
  facts/         the facts registry: stewardship, edits, proposals from drafts, terms
  export/        DOCX writer, XLSX fill-in-place, branded proposal templates, CRM CSV preview, Word round-trip tags
  confidential/  the public copy of a final PDF (D-494): pages drawn to pictures with the boxes burned in, an invisible text layer read back by OCR off those pictures only, then checked and refused when anything blacked out can still be read, a box is not solid, a page cannot be read back, or the file holds more than pictures and that layer
  outcomes/      submission, outcome, lessons and loss themes, similar past bids, CRM pipeline import (D-082, D-087)
  crm/           the CRM connection: adapter, Zoho reader, five-minute sync (D-136), write-back (D-139), create (D-180), the write switch
  rfp/           RFP details, close and reopen, stages, lifecycle, labels, short names, deadline words
  today/         the Today queue: one act per thing waiting on a person
  feedback/      notes people send the team about the app, with where they were and a picture; answers on My feedback, read and answered by a super admin's agent key (D-239)
  people/        SME directory: owners, backups, away, leavers
  insights/      Leadership, Library and Team rollups (read-only)
  radar/         opportunity radar: the fit read at triage (past bids like this, library share), deterministic
  portals/       the portal watch: public buyer portals read each morning into Intake, each notice with why it came in (D-143)
  freshness/     the staleness checks behind Today's "look again" acts
  actions/       every act defined once (`defineAction`): principal, role, closed check, registry. A button exports `serverAction("name", …)`; a new server action without a definition fails the parity guard (WO-ask). Ask's cards (`cards.ts`: `mintCard`, and `press`, the one way a card runs) and one write per tool call (`calls.ts`)
  ask/           Ask's conversation store (`store.ts`): conversations only their owner reads, turns saved whole at each step, "Interrupted by an update" after a restart, the model's history built on the server, review links and keys scrubbed, 90 days unless pinned or shared. The untrusted sources (`untrusted.ts`: the list, `outside()`); a step that reads one marks its conversation for good. The views (`view.ts`, `views/`): `readView(path)` returns what a page shows, through the page's own loader (moved into lib), with outside text wrapped; every page has a view or a reason (`views.test.ts`)
  agent/         MCP tools (hosted /api/mcp and stdio), agent keys, work, propose and request lanes, caps, routines
  plugins/       the skills the Signet plugins for Claude and ChatGPT carry, built from the MCP instructions, playbooks, policy and `docs/plugins/rules/` (D-586)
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
  measures/      D-450, read only: how long a bid took, question-list fixes, time in Signet, how much of the first AI draft people kept, calibration of bid recommendations, and the bid replay eval case
  deps/ design/ log/  guards and plumbing: the dependency audit gate, design-rule tests, the server logger and client error reports
src/app/         routes: today, rfps/[rfp_id]/*, intake, content (Library), insights, people, settings, policy, r/[token] (review links), api/mcp
src/components/  what pages draw; pure helpers live in src/lib and are re-exported here, never the other way (`lib/import-boundary.test.ts`)
```
