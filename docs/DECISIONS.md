# Decisions

Append-only. One entry per decision that a later reader would otherwise have to rediscover. The plan (§9) records overrides of the master spec and the vault; this file records build-time choices below that level.

## D-001 · 2026-09-21 · Stack versions
Next 16.3 (App Router, Turbopack), React 19, Tailwind 4, shadcn (base-nova style, neutral), Drizzle 0.45 + better-sqlite3 13, Vitest 5, Zod 4, Vercel AI SDK 7 with `@ai-sdk/{openai,anthropic,azure,google}`, `@typesafe-ai/sdk` 0.6. `@types/node` pinned to 22 (Node 22 runtime; vitest 5 rejects 20). Subagents check current APIs through the Context7 docs connector, not memory.

## D-002 · 2026-09-21 · Additions to the vault schema
Added for the demo, not in vault v1.0.0: `people` (the 54-person SME list), `document_chunks` (text with locators), `ai_runs` (provenance envelope + cost telemetry, one row per model call), `retrieval_snapshots` (two-phase retrieval), `required_artifacts`, `verification_ledger` (BR-013), `facts_registry` (registry + D1/D3 overlay), `sme_questions` (draft, approval, status; nothing sends), `jobs`, `settings`, `workflow_events.sequence` (M6). Extra columns: `requirements.kind` and `answer_slot` (for XLSX fill-in-place), `response_items.claims`, `governance_flags`, `risk_score`, `rfp_opportunities.next_action/blocker` (BR-020), `content_items.origin/usage_count/content_hash`.

## D-003 · 2026-09-21 · Anthropic key source
The kickoff said to read Connor's Anthropic key "from his environment". No `ANTHROPIC_API_KEY` exists in the shell env, shell rc files, Claude settings, or the keychain. Used `~/Desktop/Coding/API Keys/Anthropic API Key - TSI Marketing Machine.md`. Connor can replace the line in `.env`. Reversible in one edit.

## D-004 · 2026-09-21 · Task schemas wrap results in a status envelope
Every task output is `{ status: ok | cannot_complete_safely, result, failure }` so a model can decline per the vault's failure contract (P001–P009) without breaking `generateObject`. Zod strips unknown keys, so persistence ids in a model output never survive parsing.

## D-005 · 2026-09-21 · AI-TASK-011 sme_question_drafter
Not in the vault task catalog. Added because plan §2a stage 9 and §4 step 8 need a drafted, targeted SME question that Nikki approves before anything is (later, outside the demo) sent. Reasoning tier. Output is a body and a status record only.

## D-006 · 2026-09-21 · Judge primitives named after TypeSafe's
`noul` (yes/no probability), `choice`, `score`. The LLM fallback returns the same shape with `calibrated: false`; the UI labels those probabilities "estimated".

## D-007 · 2026-09-21 · Task graph lives in STATUS.md
This Code-tab session has no todo tool. The graph in `docs/STATUS.md` is the task list and stays on disk across compactions.

## D-008 · 2026-09-21 · UI skills from ui-skills.com
Saved to `.claude/skills/`: `interface-design` (dashboards, admin, SaaS craft; has `/interface-design:design-review` and `design-deslop`), `baseline-ui` (fast deslop pass; no gradients, one accent per view), `web-design-guidelines` (Vercel UX and accessibility review), `fixing-accessibility` (forms, dialogs, keyboard, focus). Not taken: duplicates of installed skills (impeccable, ui-ux-pro-max, react-best-practices), landing-page and 3D skills. App shell and every screen use `impeccable` + `tsi-design-system` for brand and `interface-design` for product-UI craft; `baseline-ui` and `web-design-guidelines` run at each day's review.

## D-009 · 2026-09-21 · Facts-registry demo overlay lives in the repo
The KB registry has 19 rows. The D1 (10,000+ headcount) and D3 (drop HITRUST; ISO 27001 "aligned"; NIST correction) corrections are loaded as `facts_registry` rows with `source = demo_overlay`, labeled "pending Budish sign-off". The KB is not edited.

## D-010 · 2026-09-21 · Sonnet builders while Opus is overloaded
Opus 5 subagents died on server-side errors (HTTP 529/500) seven times tonight before writing a file: three on the spike, two on ingest, two on gateway. The coordinator ran the spike itself. Ingest and ai-gateway are relaunched on Sonnet with the identical work orders (gateway after its third Opus failure); the coordinator reviews its output with the same definition of done, and the end-of-day Opus review covers it when Opus is back. Reason: the Friday deadline outranks the Opus-for-code preference in `~/.claude/CLAUDE.md`. Revert to Opus for the next module once a launch succeeds.

## D-011 · 2026-09-22 · OpenAI is the working provider for now
Connor is holding off on Anthropic API credit. `AI_DEFAULT_PROVIDER=openai` in `.env`; the settings seed follows it, and the live db's tiers were switched to the OpenAI seed (fast `gpt-5-nano`, reasoning `gpt-6-astra`). Plan §8b's $10 ceiling stays in `.env` (`OPENAI_SPEND_CEILING_USD`); Connor raises it by editing that line. Bulk work (library import, dedup) never calls a model anyway. Revert by setting the env var back to `anthropic` and re-saving tiers in Settings.

## D-012 · 2026-09-22 · Extraction reads the first 180k characters of a package
Requirement decomposition used its own 1,000,000-character budget, which on the Saskatchewan package (a 287-page "Additional Documents" PDF that turns into TSI sample reports and a services agreement after page 77) meant eight fast-tier windows at roughly a minute each and a stream of page-footer "requirements". Decomposition now shares the metadata budget (`DEFAULT_MAX_CHARS`, 180k): the questionnaire and the first 77 pages of the solicitation, about five minutes end to end, with the trimmed items named in the `extraction.requirements_recorded` event and on the page. A questionnaire row that has an answer cell is always `kind: question`, whatever the model labelled it. The talk track pre-runs extraction before the demo and says which files were trimmed. Revert by passing `maxChars` explicitly.

## D-013 · 2026-09-22 · Reasoning tasks no longer decline for missing citations
Every OpenAI run of AI-TASK-006/007/008 returned `cannot_complete_safely` because the shared prompt block said "every material statement must cite supplied source_reference_ids" and the models treated unapproved policy values and uncited application records (counts, states) as grounds to refuse; the demo db's three decision packages were stub text. The block now distinguishes application records (usable as given, labelled "from the application record") from source content, and reserves declining for empty input, invented facts or irreconcilable sources. The vault prompt specs P006–P008 are not edited; the deviation is recorded here.

## D-014 · 2026-09-22 · Fixes from the Opus audit that change behaviour
From `docs/reviews/2026-09-22-opus-audit.md` (A1–A21) and the day-2 leftovers (E5–E9, L2–L9). Behaviour a demo presenter will notice:
- **D3 is broader.** Any HITRUST mention is blocked; any ISO 27001 mention is blocked unless the same sentence says aligned/alignment. `approveResponse` runs this check itself, so skipping "Run checks" no longer lets a certification claim through.
- **Drafting needs a pursue decision** (or an active pre-decision authorization whose permitted tasks include `response_drafting`; the pending policy list doesn't). Unity and Denver can't draft until pursued.
- **Extraction and "Draft all remaining" run detached.** The button returns at once; the page re-reads the job every 4 s. A `running` job older than 15 minutes reads as failed.
- **Model calls time out at 120 s with one retry**; failed-validation tokens are counted.
- **Sources the judge scores 2 or lower are dropped**; with none left the draft declines and the drafting tab offers an SME question for an undrafted requirement.
- **TSI_CANADA RFPs also retrieve ARM content** (adjacency map in `draft.ts`). Ranking blends bm25 with 0.25 × ln(usage+1).
- **Exports, the workbook fill and the checklist share `latestResponses`**: only a latest version that is approved ships.
- **Submission authorization** is accepted from drafting through final_qa (nothing moves an RFP through the review states yet) and hashes only the latest DOCX and workbook fills.
- **Re-import** keeps the version on unchanged text and demotes an approved item whose text changed (ledger row + event). The three KB items that read approved with no ledger row were demoted on the live db (A7, correlation `a7-one-time-2026-09-22`); `demo:reset` repeats the check.
- **Uploads** accept 50 MB (server actions and the proxy body cap).
- Kept on purpose: the reranker still reads 1,200 characters per candidate (twenty candidates per question at 6,000 would multiply judge input fivefold); the citation check, which decides green/amber/red, now reads the drafter's frozen slice.

## D-015 · 2026-09-22 · GPT-6 Luna and Sol replace gpt-5-nano and gpt-6-astra; model picker
Connor's call. OpenAI tiers: fast `gpt-6-luna` ($0.10 / $0.50 per 1M), reasoning `gpt-6-sol` ($2 / $10 per 1M). Both ids confirmed in the key's `/v1/models` list and prices read from developers.openai.com/api/docs/pricing (standard tier) on 2026-09-22. Astra ($10 / $50, and it was priced correctly after all) is out of the catalog; its old `ai_runs` rows keep the cost they recorded. `MODEL_CATALOG` in `ai-gateway/settings.ts` is the one list behind the Settings model picker and the price table; `getPrices` lays the catalog over the stored table so a new catalog model is priced on an existing db. Azure and Google stay typed-id only. Live tiers switched through the picker. Supersedes the model ids in D-011.

## D-016 · 2026-09-22 · Ten more UI skills; design-review stripped of its outbound calls
Installed into `.claude/skills/` with `npx skills add <repo> --skill <name> -a claude-code -y --copy` (commands confirmed on each ui-skills.com page; `skills-lock.json` records sources and hashes): `better-interface`, `better-layout`, `better-writing`, `better-accessibility` (jakubkrehel/skills), `improve-ui`, `create-design-md` (ibelick/ui-skills), `refactoring-ui` (s0xDk/refactoring-ui-skill), `design-review` (Superfuture/design-review), `prefer-container-queries` (flornkm/skills), `tailwind-token-consolidation` (millionco/skills). No skill ships scripts. `design-review` as published sends an anonymous usage ping to a third-party endpoint on every run, and its "Pro mode" posts the reviewed code and notes to an outside service. Both sections were removed from the installed copy because TSI code and screenshots are confidential, and Connor confirmed keeping only the stripped version; a `skills update` would restore them, so re-strip after any update. Use: `create-design-md` for `docs/DESIGN.md`, `improve-ui` and `design-review` for audits, `interface-design` with `impeccable` for page specs.

## D-017 · 2026-09-22 · UI redesign direction (Connor, from rendered options)
Spec: `docs/DESIGN.md`, `docs/ui/`. Four choices, each picked from two rendered options in `docs/ui/decisions/`:
- **Typeface: Geist + Geist Mono** (next/font/google). Measured at 13 px: x-height 0.530 em vs Inter 0.516, rows 4% narrower; Geist Mono sets IDs, locators and hashes. Poppins leaves the app. TSI brand rules don't bind this app's UI (Connor, 2026-09-22); the logo stays.
- **Front door: Today**, a queue of pending human decisions with the evidence beside each. The RFP table stays at `/rfps`.
- **RFP workspace: Package, Decide, Write, Submit, Activity.** Eleven tabs become four stages plus Activity; Drafting and Review merge into one Answers workspace; old tab URLs redirect to their sub-view.
- **Accent: ink primary.** TSI Dark Blue for primary actions; TSI Bright Blue only for focus, selection, links and running AI jobs. Green, amber, red and the blocked slab are reserved for evidence and governance verdicts.

## D-018 · 2026-09-22 · SME review links and exports (recommended by Claude; link model confirmed by Connor 2026-09-23)
- **Review links until Entra.** Connor asked for a recommendation: SMEs need to review and edit without logins now; Entra comes later. A `review_requests` row per request holds a hashed random token, one target at one version, the named reviewer, due and expiry (14 days) and status. `/r/<token>` opens that one item only; every act records the named reviewer with `metadata.via = "review_link"`; SME edits create a new version or a change proposal and never promote to trusted. Nothing sends: Nikki pastes the link into her own email. With Entra the same page requires sign-in and the token becomes a plain deep link. Connor confirmed this as written on 2026-09-23, with the 14-day expiry. Built on 2026-09-23: the `review_requests` table (migration 0001), `src/lib/review/review-links.ts`, the `/r/<token>` page, "Or send a review link" under Ask an expert on Write, and the list with Withdraw on Write › SME questions. The 14-day expiry lives in `policy.sme.review_link_expiry_days`. A library edit through a link stays on the request row as a proposal until the content inbox exists. Spec: `docs/ui/pages/sme-packet.md` Access.
- **Exports.** Anyone who can see library content can export it (Connor). No extra export controls.

## D-019 · 2026-09-23 · Shared copy runs on Railway; no hosted database yet (Connor, from Claude's recommendation)
Nikki gets a hosted copy after the Friday demo. Vercel would need an async rewrite of the ~440 synchronous SQLite calls (Turso) plus Vercel Blob for files and Vercel Pro, too much change to the demo code this week. The app runs unchanged on Railway with a volume at `/app/data`, behind a `SITE_PASSWORD` prompt; `/r/<token>` review links stay open. The hosted copy has its own db, so its own `OPENAI_SPEND_CEILING_USD`. Steps and data options: `docs/DEPLOY.md`. Vercel stays the later path if this becomes a multi-user product.

## D-020 · 2026-09-23 · Library documents and a capped AI tagging pass (Connor chose "Run it" on Claude's recommendation)
- **Documents.** The SharePoint cleanup Nikki asked Joana for (compliance and certifications, insurance and W-9s, resumes, bios and org charts, 2026 templates, the SME list) goes onto library shelves as `attachment` items with origin `document_library`. What each file is, its entity (TSI or TSI Canada), valid-through date and person come from the folder and filename (`docs/LIBRARY-IMPORT.md`), not a model. The files are copied to `data/library`. Archive -> `archived`, past the date in the filename -> `stale`, and an older version of the same document -> `superseded` with `metadata.superseded_by`. The importer never changes a status a person set. `people.phone` (migration 0003) holds SME and backup phones, and backups are `domain_owners` rows with `role_type = backup` and the subject area in `subdomain`.
- **Tagging pass.** This amends the AGENTS.md line "Bulk work (library import, dedup) never calls a model" for one named pass, `scripts/enrich-library.ts`. The import itself stays model-free. TypeSafe Jev (the judge) proposes a topic, a line of business, a document type for unplaced files, and an out-of-date flag, each with a calibrated probability. A topic at 0.8 or above is added to the item's tags, and the rest stay as suggestions. AI-TASK-012 (`library_item_summarizer`, fast tier) writes one summary line per item and reads the issuer and dates in certificates. A date it reads sets the review date only when the filename had none. Caps: $3 of OpenAI spend per run (on top of the $10 ceiling) and 5,000 Jev calls, because TypeSafe returns no price. It resumes: an item already done at the same content hash is skipped. The results sit in `metadata.enrichment` and survive a re-import unless the text changes. Nothing here touches trust status.
