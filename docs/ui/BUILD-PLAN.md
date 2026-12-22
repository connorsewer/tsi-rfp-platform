# UI build plan

Spec: [`../DESIGN.md`](../DESIGN.md), [`IA.md`](IA.md), [`components.md`](components.md), [`pages/`](pages/), prototypes in [`prototypes/`](prototypes/). Decisions: DECISIONS.md D-017.

**Wave 1** is buildable by two builders by Thursday night, 2026-09-24, without breaking the working app: tokens, type, app shell, shared status components, the evidence panel, Today, Write › Answers, library home and content detail. **Wave 2** is everything else.

## Rules for every UI work order

1. **Migration order: tokens, then the shell, then shared components, then pages.** A page work order never starts before the components it names exist.
2. **Nothing breaks mid-migration.** New tokens keep the old variable names as aliases until Wave 2 removes them. New components land beside the old ones, and the old exports re-export the new ones (`components/rfp/chips.tsx` keeps its export names). Wave 1 moves no route folder (IA.md migration rule).
3. **Server actions and `src/lib/**` don't change** in UI work orders, except where a work order names a new read function or action. Shared contracts (`CONVENTIONS.sharedContracts` in `src/lib/rules.ts`) never change.
4. **File lanes don't overlap.** Each work order lists the files it may touch. A builder who needs a file outside the lane stops and asks the coordinator.
5. **Before and after:** `npm test`, `npm run typecheck`, `npx eslint src`, `npm run build`, then a browser check of the listed routes at 1440 × 900 and 1280 × 800 with a screenshot. Run `python3 docs/ui/check-contrast.py docs/ui/prototypes/tokens.css` after any token change.
6. **Skills:** read `docs/DESIGN.md` first. Use `interface-design` and `impeccable` while building, `baseline-ui` and `better-accessibility` on your own output before reporting, and `fixing-accessibility` for dialogs and forms.
7. **No new dependency** beyond the ones a work order names (components.md lists them with sizes).
8. **Coordination.** Another session is editing `src/` this week. Start a work order only on a clean tree at the latest commit, and tell the coordinator the files you touched. Builders never commit.

## Wave 1 schedule

| Slot | Builder A (shell lane) | Builder B (components lane) |
|---|---|---|
| Tue night | WO-UI-01 Tokens and type | WO-UI-03 Status components |
| Wed AM | WO-UI-02 App shell | WO-UI-10 Library home |
| Wed PM | WO-UI-04 RFP header and stage bar | WO-UI-05 Evidence panel |
| Thu AM | WO-UI-06 Today | WO-UI-07 Write › Answers, part 1 |
| Thu PM | WO-UI-11 Content detail | WO-UI-08 Write › Answers, part 2 |
| Thu night | WO-UI-12 (no preselected choices), coordinator review, rehearsal of the talk track on the new UI | stretch: WO-UI-09 (RFP tab cleanup) |

Dependencies: 02 ← 01 · 04 ← 02, 03 · 05 ← 02, 03 · 06 ← 02, 03 · 07 ← 04, 05 · 08 ← 07 · 10 ← 01, 03 · 11 ← 03, 05.

**Cut line.** WO-UI-12 is never cut: it fixes a rule violation, not a look. If Wednesday slips, drop in this order: WO-UI-09, then the content detail Usage tab, then the Today detail-pane forms (items link to their stage instead). The demo path (Today → Write → Library → item) survives each cut.

---

## WO-UI-01 · Tokens and type

Owner: builder A. Wave 1. Half day. Spec: DESIGN.md (frontmatter and Themes), `docs/ui/prototypes/tokens.css`.

**Files:** `src/app/globals.css`, `src/app/layout.tsx` (font loading only).

**Deliver**
1. Replace the `:root` block in `globals.css` with the DESIGN.md light tokens (OKLCH), as CSS variables named as in `tokens.css`. Map shadcn's variables onto them: `--background`, `--foreground`, `--card`, `--popover`, `--primary` (ink), `--primary-foreground`, `--secondary` (surface-subtle), `--muted`, `--muted-foreground` (text-secondary), `--accent` (surface-hover), `--border`, `--input` (border-strong), `--ring` (focus), `--destructive` (gov-contradicts), sidebar variables (rail).
2. Keep the old names as aliases so current pages don't break: `--gov-green` → `--gov-supports`, `--gov-amber` → `--gov-unverified`, `--gov-red` → `--gov-contradicts`, `--gov-blocked` stays, `*-tint` → the matching `-bg`. `--accent-strong` → `--link`. `--lob-green`, `--lob-orange` stay unused.
3. Add the dark block under `:root[data-theme="dark"]` exactly as DESIGN.md Themes. Don't wire a toggle (Wave 2).
4. Radius: `--radius` 7px; `--radius-sm` 5px, `--radius-md` 7px, `--radius-lg` 10px; drop the 14 px card radius.
5. Fonts: Geist and Geist Mono through `next/font/google`, `variable: "--font-sans"` and `"--font-mono"`, subsets `latin`. Remove Poppins. Body weight 400 (remove `font-medium` from the `body` rule). `font-variant-numeric: tabular-nums` stays on `table` cells only via `td.num`/`.tabular-nums`, not on `table` text as a whole.
6. Add `@theme inline` entries for the new tokens so Tailwind utilities exist (`bg-surface`, `text-secondary`, `border-strong`, `text-gov-supports`, and so on) and the spacing tokens `row`, `row-compact`, `control`.
7. Add the motion tokens and the `prefers-reduced-motion` block.

**Tests:** contrast script passes; `npm run build`; screenshots of `/work`, `/rfps/[id]/drafting`, `/content` before and after (expect Geist and flatter color; no layout breakage).

**Do not:** change any component or page. Don't rename a variable a component uses without an alias.

**Done when:** every current page renders with the new tokens and nothing is unstyled.

## WO-UI-02 · App shell

Owner: builder A. Wave 1. Half day. Spec: `pages/shell.md`, IA.md Rail.

**Files:** `src/app/layout.tsx`, `src/components/shell/*`, new `src/lib/shell/counts.ts`, `src/components/ui/sidebar.tsx`, `resizable.tsx`, `sonner.tsx`, `kbd.tsx`, `scroll-area.tsx` (via `npx shadcn add`), `public/brand/tsi-primary-black.png` (copy from `docs/ui/prototypes/assets/`).

**Deliver**
1. `npx shadcn add sidebar resizable sonner kbd scroll-area breadcrumb tooltip` (base-nova). Add `nuqs` and its `NuqsAdapter` for the app router in the root layout.
2. Rail per shell.md: light, 224 px, collapsible with `[`, logo height 18 (width computed), groups and counts from `src/lib/shell/counts.ts` (one function, plain SQL counts listed in shell.md), actor footer.
3. Top bar: breadcrumb (reuse `SEGMENT_LABELS`), the ⌘K trigger as a button that does nothing yet (palette is Wave 2), demo-data tag. Remove the model-spend badge from the top bar.
4. Evidence panel slot: the page area and a right panel inside `ResizablePanelGroup`; the panel renders only when `?ev=` is present (nuqs `useQueryState('ev')`), width 400 default, 320 to 560, persisted per user. Render a placeholder body until WO-UI-05.
5. `Toaster` (sonner) mounted once. Density cookie read in the layout; `data-density` on `<html>`.
6. Keep the skip link and landmarks. Mobile: rail as sheet under 1024 px.

**Tests:** existing tests pass; one Vitest for `counts.ts` against a scratch db; keyboard: `[`, Tab order, skip link.

**Do not:** touch `/rfps/[rfp_id]/layout.tsx` (WO-UI-04) or any page.

**Done when:** every route renders inside the new shell; `?ev=x` opens an empty panel and Back closes it.

## WO-UI-03 · Status components

Owner: builder B. Wave 1. Half day. Spec: DESIGN.md Components, `docs/ui/decisions/governance.png`, components.md section 3.

**Files:** new `src/components/tsi/` (`governance-chip.tsx`, `verdict-rollup.tsx`, `confidence-meter.tsx`, `state-pill.tsx`, `pending-approval.tsx`, `kbd-hint.tsx`, `governance-map.ts`, `governance-map.test.ts`); shims in `src/components/rfp/chips.tsx`, `confidence-band.tsx`.

**Deliver**
1. `governance-map.ts`: pure functions from every enum value in DESIGN.md's chip table to `{ family, label, icon }` (trust status, number-check verdict, citation verdict, gate system classification and final disposition, extracted field status, d3). Labels are the words in DESIGN.md ("Unreviewed", "Not in registry").
2. `GovernanceChip({ family, label, icon?, suggested?, by? })`, `VerdictRollup({ blocked, contradicts, unverified, supports })` with the spelled-out accessible name, `ConfidenceMeter({ value, name })` using `bandFor` from `src/lib/draft/confidence.ts`, `StatePill({ state, mine? })` with sentence-case labels from `components/rfp/labels.ts`, `PendingApproval({ approver })`, `KbdHint`.
3. Shims: `StateChip`, `TrustChip`, `GovernanceChip`, `PendingApprovalChip` in `components/rfp/chips.tsx` and `ConfidenceBand` in `confidence-band.tsx` keep their names and props and render the new components, so every page picks up the new encoding with no page edits.

**Tests:** `governance-map.test.ts` asserts every value of `TRUST_STATUS`, `GATE_FINAL_DISPOSITION`, `GATE_SYSTEM_CLASSIFICATION`, `EXTRACTED_FIELD_STATUS`, `NUMBER_CHECK_VERDICT` maps to a family and a non-empty label, and that low confidence never maps to a governance family. Render-to-string test for the rollup's accessible name.

**Done when:** `/rfps/[id]/extraction` shows neutral confidence meters and dashed amber "Missing" chips; `/work` "Unassigned" is no longer amber.

## WO-UI-04 · RFP header and stage bar

Owner: builder A. Wave 1. Half day. Spec: `pages/shell.md` (RFP rows), IA.md migration rule.

**Files:** `src/app/rfps/[rfp_id]/layout.tsx`, `src/app/rfps/[rfp_id]/active-tab.tsx` (replace), `src/components/rfp/workspace-header.tsx` (replace with `rfp-header.tsx`), new `src/components/rfp/stage-bar.tsx`, `src/components/rfp/stages.ts` (+ test).

**Deliver**
1. `stages.ts`: the route-segment to stage map and sub-view lists from IA.md; stage progress text from data (Package ✓ when attested and extracted, Decide ✓ when a bid decision and tier exist, Write "N of M approved").
2. `RfpHeader`: one line of facts per shell.md, decision with its suggestion, owner assign link (existing `assignOwner`), spend with two decimals.
3. `StageBar` with `SubNav` on the right; active stage from the segment.
4. `/rfps/[id]` redirects to the stage that holds the next act (package until attested, decide until tier, write until all approved, then submit).

**Tests:** `stages.test.ts` covers every existing tab segment. Browser: every tab still renders; the header is one block about 100 px tall.

**Do not:** edit tab pages (WO-UI-09 removes their duplicated titles).

## WO-UI-05 · Evidence panel

Owner: builder B. Wave 1. Half day. Spec: shell.md (panel row), write-answers.md (Panel rows), components.md `EvidencePanel`, `CitationRef`, `LibraryCard`.

**Files:** new `src/components/evidence/*`, new `src/lib/evidence/load.ts` (+ test), `src/components/rfp/citation.tsx` (shim to `CitationRef`), the panel body slot created by WO-UI-02.

**Deliver**
1. `load.ts`: `loadEvidence(db, ref)` for kinds `item` (content_items + snapshot context when given), `chunk` (document_chunks + package_items, with the locator), `fact` (facts_registry), `run` (ai_runs). Pure reads.
2. Panel body renders the kind with tabs where the spec lists them (Write: Source, Frozen set, Registry, Run).
3. `CitationRef`: numbered pill or locator text; hover preview (`hover-card`); click sets `?ev=`. Replace the navigation in `citation.tsx` with it (same props).

**Tests:** `load.test.ts` on a scratch db for each kind and for a missing id.

**Done when:** clicking any citation on Extraction or Requirements opens the panel with the page text and locator, and Back closes it.

## WO-UI-06 · Today

Owner: builder A. Wave 1. Half day. Spec: `pages/today.md`, prototype `today.html`.

**Files:** new `src/app/today/*`, new `src/lib/today/acts.ts` (+ test), new `src/components/today/*`; `src/app/page.tsx` and `src/app/work/page.tsx` become `redirect("/today")` (keep `src/app/work/actions.ts`).

**Deliver**
1. `openActs(db, actorId)` for the kinds in today.md (all fifteen), grouped and ordered by the printed rule.
2. Queue list and detail pane; detail renders the existing forms for `assign_owner`, `confirm_fields`, `attest_package`, and a "Open in <stage>" link for the rest.
3. J/K, ↵, ⌘↵, O per today.md.

**Tests:** `acts.test.ts` on a scratch db seeded to produce each kind at least once, and the ordering rule.

**Done when:** the demo db shows the eight acts and one waiting item in the prototype's order.

## WO-UI-07 · Write › Answers, part 1 (list, answer, citations)

Owner: builder B. Wave 1. Half day. Spec: `pages/write-answers.md`, prototype `write.html`.

**Files:** `src/app/rfps/[rfp_id]/drafting/page.tsx`, new `src/components/write/*` (list, answer body, claims, checks, confidence).

**Deliver**
1. Three-pane layout: list (300), answer column (max 760), evidence panel open by default on this route.
2. List with filter and state toggle (`?filter=`, `?q=` via nuqs), sections, virtualized past 200 rows.
3. Answer column: meta, question, decision banner (from `response_items` and the `response_item.approved` event), body with citation markers mapped to snapshot ranks via `CitationRef`, flagged-phrase marks, Checks, Claims, Confidence.
4. Not-drafted state with "Draft this answer" (`draftOneAnswer`) and the cost line.

**Tests:** a pure `mapCitationMarkers(text, sourceSet)` with a test (markers become ranks; unknown ids fall back to "source").

**Done when:** 4.01 on the demo db matches `write.png` apart from the action bar.

## WO-UI-08 · Write › Answers, part 2 (acts)

Owner: builder B. Wave 1. Half day. Spec: `pages/write-answers.md` (Bar rows, states, keyboard).

**Files:** `src/components/write/*` (action bar), `src/app/rfps/[rfp_id]/drafting/page.tsx`. Reuses `src/components/review/review-forms.tsx` pieces and the `review/actions.ts` and `drafting/governance-actions.ts` server actions unchanged.

**Deliver**
1. Sticky action bar: Ask an expert (sheet with `draftQuestion`), Send back (`sendAnswerBack`, reason required), Run checks (`runGovernanceChecks`, with `JobStatus`), Edit (`saveEdit`, textarea), Approve (`approveAnswer`; override reason field that names each blocked or red flag).
2. "Draft all remaining" in the list header (`draftRemainingAnswers`).
3. Keyboard: E, ⌘↵, D, C, 1 to 9, Esc.
4. The Review tab keeps working unchanged (Wave 2 redirects it).

**Done when:** the talk track's step 7 and 7b run on this screen: draft, check, edit to add the 4,900 / HITRUST sentence, check again (red and blocked), approve refused without a reason, approve with the reason.

## WO-UI-09 · RFP tab cleanup (stretch)

Owner: either builder. Wave 1 stretch. Half day. Spec: AUDIT.md findings 2 and 3.

**Files:** the top block of each `src/app/rfps/[rfp_id]/*/page.tsx` except `drafting`.

**Deliver:** remove each tab's H2 title and intro paragraph (the stage bar names the page); move any sentence that carries a rule into the relevant empty state or a help line under the form; left-align centered cells on Package and Extraction; fix the horizontal overflow on Timeline (`min-w-0`, cell truncation).

## WO-UI-12 · No preselected human choice (fix)

Owner: either builder. Wave 1. One to two hours. Found by the Wave 2 spec pass; DESIGN.md "Don't preselect the human choice" and vault 05_Decision_Package_UI ("never preselect the human choice").

**Files:** `src/components/decide/decision-form.tsx`, `tier-form.tsx`, `src/components/intake/review-form.tsx`, `src/components/submission/forms.tsx` (outcome and authorization forms), `src/components/extract/gate-form.tsx`.

**Deliver:** remove the default selection from every always-human choice: `DecisionForm` (today `useState(systemRecommendation)`), `TierForm` (defaults to the recommendation), intake `ReviewForm` (defaults to "Deleted untracked"), `OutcomeForm` (defaults to "unknown"), `AuthorizationForm` (defaults to the first extracted submission method), `GateForm` (defaults to the current value). Show the recommendation beside the control as a dashed "suggested" chip instead. Submit stays disabled until a choice is made, with the reason shown.

**Tests:** render-to-string tests that no radio or select in these forms has a selected value on first render.

## WO-UI-10 · Library home

Owner: builder B. Wave 1. Half day. Spec: `pages/content-home.md`, prototype `library.html`.

**Files:** `src/app/content/page.tsx`, new `src/components/library/*`, new `src/lib/library/facets.ts` (+ test), new `src/app/content/export/route.ts`. Adds `@tanstack/react-table` and `@tanstack/react-virtual`.

**Deliver**
1. Header, search (`searchContent`, `?q=`), health strip (live counts), queue tiles, facet column (`?trust=&lob=&topic=&type=`), DataTable with the default columns and the column menu, sort.
2. Preview panel via `?ev=item:<id>` (uses WO-UI-05 when it lands; until then a local panel).
3. CSV export of the filtered set with `csvCell`.

**Tests:** `facets.test.ts` (counts and filter composition on a scratch db).

**Done when:** `/content` matches `library.png`; filtering by LOB and topic updates counts and rows in under 200 ms on the demo db.

## WO-UI-11 · Content detail

Owner: builder A. Wave 1. Half day. Spec: `pages/content-detail.md`.

**Files:** new `src/app/content/[id]/*` (page, `actions.ts`, `not-found.tsx`), new `src/components/library/detail/*`.

**Deliver**
1. Header with the seven-question strip, tabs Content, Evidence, Usage, Reviews.
2. `recordTrustDecision` server action calling `promoteContentItem` (no other trust writer), with the radio choice (no default), required note rules, actor line.
3. Owner assignment on the side column (records actor and time).

**Tests:** action test on a scratch db: each choice writes one ledger row, one status change, one event; an empty actor or a missing required note is refused.

**Done when:** approving an item from its detail page moves the Library health strip's Approved count by one.

---

## Wave 2 work orders

Same format, same rules. Each is about half a day unless marked.

| WO | Scope | Spec | Files (lane) | Depends on |
|---|---|---|---|---|
| WO-UI-20 | Command palette (cmdk via shadcn `command`) with the groups in IA.md | IA.md, shell.md | `src/components/shell/command-palette.tsx`, `src/lib/shell/palette.ts` | 02 |
| WO-UI-21 | Route moves to stages with `redirect()` stubs at every old path | IA.md route map | `src/app/rfps/[rfp_id]/**` folders | 04, 07, 08, all Wave 2 stage pages merged |
| WO-UI-22 | Portfolio `/rfps` (TanStack table, leadership read-only) | `pages/rfps-portfolio.md` | `src/app/rfps/page.tsx`, `src/components/rfp/portfolio/*` | 10 |
| WO-UI-23 | Package stage: Files, Fields, Requirements with Gates filter | `pages/package.md` | package, extraction, requirements pages and `src/components/{package,extract}/*` | 05, 09 |
| WO-UI-24 | Decide stage: decision with `HumanActForm`, tier, pre-decision, plan (one day) | `pages/decide.md` | decision, plan pages, `src/components/decide/*` | 03, 05 |
| WO-UI-25 | Write › SME questions, Library used, Facts registry | `pages/write-sme.md`, `write-library-used.md`, `write-registry.md` | `src/app/rfps/[rfp_id]/{review,drafting/registry}`, new write sub-views | 08 |
| WO-UI-26 | Submit stage: export, checklist, authorization, receipt, outcome | `pages/submit.md` | export, submission pages, `src/components/{export,submission}/*` | 03 |
| WO-UI-27 | Activity with `FacetFilter` and the run detail in the evidence panel | `pages/activity.md` | timeline page | 05 |
| WO-UI-28 | Intake list and detail | `pages/intake.md` | `src/app/intake/**`, `src/components/intake/*` | 03 |
| WO-UI-29 | Settings and Policy (spend meter moves here) | `pages/settings.md`, `policy.md` | `src/app/{settings,policy}/**` | 03 |
| WO-UI-30 | Search and ask, three panes (one day; ask needs a new AI task: contract change, coordinator first) | `pages/content-search.md` | `src/app/content/search/**` | 10 |
| WO-UI-31 | Review center (cards, four buttons) | `pages/content-review.md` | `src/app/content/review/**` | 11; `content_change_proposals` table (contract change) |
| WO-UI-32 | Source inbox grouped by trigger | `pages/content-inbox.md` | `src/app/content/inbox/**` | 31; finals ingest (phase 1) |
| WO-UI-33 | SME packet `/r/[review_id]`, 375 px first | `pages/sme-packet.md` | `src/app/r/**` | 05; review request table (contract change) |
| WO-UI-34 | Tiptap editor for content body and answers; versions with `diff` (one day) | content-detail.md, write-answers.md | `src/components/editor/*` | 11, 08 |
| WO-UI-35 | Dark theme toggle and audit of every page in dark | DESIGN.md Themes | `globals.css`, rail footer | all pages |
| WO-UI-36 | Motion pass (approval landing, queue exit, panel) with `motion` LazyMotion where CSS can't | DESIGN.md Motion | components only | 06, 08 |
| WO-UI-37 | Remove the token aliases and dead components (`workspace-header`, `command-center-table`, old chips) | this plan, rule 2 | shims and aliases | every page migrated |
