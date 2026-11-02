# Write › Answers

Wave 1 at `/rfps/[id]/drafting` (the route stays; the page is rebuilt). Wave 2 moves it to `/rfps/[id]/write` and `/drafting` and `/review` redirect there (`/review` → `?filter=review`). Replaces the Drafting tab and the answer half of the Review tab.

Prototype: [`../prototypes/write.html`](../prototypes/write.html) · screenshots [`write.png`](../prototypes/write.png), [`write-tall.png`](../prototypes/write-tall.png)

## Job
Draft, check, edit and approve each answer on one screen, with every claim's evidence one click away.

## Users and the act it leads to
Nikki and writers, daily during an RFP. The act is **approve answer** (a named, recorded human act), or its alternatives: send back, edit (new version), ask an expert.

## Layout

```
┌ rail ┬ RfpHeader: SGI RFP 26-26 · Drafting · White glove · Due Oct 22, 2:00 PM CST · 30 days · Owner · Decision · $0.71 ┐
│      │ ✓ Package  ✓ Decide  [Write 1 of 83 approved]  Submit  Activity     [Answers 83|SME 1|Library used 20|Registry 25] │
│      ├ list 300 ────────────┬ answer (reading column, max 760) ───────────────┬ evidence 400 ──────────────┤
│      │ ⌕ Filter             │ 4.01 · Narrative · Privacy and security · Fills  │ Evidence            ⌘\  ✕ │
│      │ [All|Mine|To draft|✓]│ Question text (15/600)                           │ [Source 3|Frozen set|Reg|Run]│
│      │ Section 4            │ ┌ NP Approved v2 over ■1 ⊗1 · reason ─────────┐ │ ◌ Unreviewed · Library item│
│      │ 4.01 The applic… ■1  │ └──────────────────────────────────────────────┘ │ Title                      │
│      │ 4.02 The applic… ○   │ ┌ Version 2 · 1,643 chars      Compare with v1 ┐ │ Cited by claims 3 and 5    │
│      │ …                    │ │ Body 15/24 with [1][2] citation pills;        │ │ LOB · Owner · Used · hash  │
│      │                      │ │ flagged phrases underlined                    │ │ excerpt                    │
│      │                      │ └──────────────────────────────────────────────┘ │ Frozen set: 20, 6 cited    │
│      │                      │ Checks ■1 ⊗1 ◌6   · flags with detail            │                            │
│      │                      │ Claims (6) · support class · sources             │                            │
│      │                      │ Confidence meters                                │                            │
│      │                      ├──────────────────────────────────────────────────┤────────────────────────────┤
│      │                      │ [Ask an expert] [Send back] [Run checks]  [Edit answer E] or [Approve answer ⌘↵] │ Open in library · Send for review · Compare │
└──────┴──────────────────────┴──────────────────────────────────────────────────┴────────────────────────────┘
```

List of requirements with answer state. Answer column in reading width. Evidence panel pinned open on this page (it can close). Action bar sticky at the bottom of the answer column.

## Elements

| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| List | Filter input | `input-group` | shadcn | client filter on label and text | `/` focuses |
| List | State filter | `toggle-group` | shadcn | `?filter=all|mine|todraft|review|approved` via nuqs | Counts from latest `response_items.status` per requirement |
| List | Section headings | plain | | first segment of `requirements.source_label` | "Section 4" |
| List | Answer row | `item`, virtualized past 200 | TanStack Virtual | `requirements` (kind = question) + latest `response_items` | Label in mono, text truncated, right: state dot (not drafted), `StatePill` (drafted, in review), or `VerdictRollup` (flags) |
| Answer | Meta line | plain | | `requirements.source_label, response_type, category, mandatory_level, answer_slot` | "Fills Appendix E, cell F4" from `answer_slot` |
| Answer | Question | `title-sm` | | `requirements.requirement_text` | |
| Answer | Decision banner | `HumanActForm` result block | custom | `response_items.owner_approved_by/at`, `response_item.approved` event (`override_reason`, `overridden_flags`) | Solid, named. Shows overridden flags as counts and the reason in quotes. Absent until approved |
| Answer | Body | reading text + `CitationRef` | custom | `response_items.response_text`; markers `[uuid; uuid]` mapped to snapshot rank from `retrieval_snapshots.source_set` | Raw ids never render (audit Blocking 3). Flagged phrases: contradicts gets a wavy red underline, blocked gets a tint with a dark bottom rule |
| Answer | Version line and compare | `DiffView` in `dialog` (Wave 2); Wave 1 uses the existing `components/draft/version-picker.tsx` | | `response_items` versions | "Version 2 · 1,643 characters · edited by Nikki Parker" |
| Answer | Checks | `GovernanceChip`, `VerdictRollup` | custom | `response_items.governance_flags` | One row per blocked and red flag with its detail; unverified trust flags collapse into one row with "Send N for review" |
| Answer | Claims | `ClaimRow` | custom | `response_items.claims` (claim_text, source_ids, support_class) | Support class as a tag: "Direct source", "Normalized from sources", and so on |
| Answer | Confidence | `ConfidenceMeter` ×3 | custom | `response_items.confidence_profile` | Source support, requirement coverage, freshness; overall number in the section head |
| Answer | Not drafted state | `EmptyState` + button | | | "Draft this answer" (`draftOneAnswer`), cost estimate line from the existing page ("about $0.10") |
| Bar | Ask an expert | `sheet` with the existing draft form | existing | `draftQuestion` | Opens the SME draft; dispatch approval lives in Write › SME questions |
| Bar | Send back | `HumanActForm` inline | existing | `sendAnswerBack` | Requires a reason |
| Bar | Run checks | button + `JobStatus` | existing | `runGovernanceChecks` (`drafting/governance-actions.ts`) | `pending` while running: Spinner before the fixed label (interaction.md Feedback) |
| Bar | Edit answer | inline editor (textarea in Wave 1, Tiptap in Wave 2) | existing | `saveEdit` | Save writes a new version and clears an approval; the button says so on hover |
| Bar | Approve answer | `HumanActForm` inline | existing | `approveAnswer` | Primary only when the latest version isn't approved. With blocked or red flags present, the form requires an override reason and names each flag it overrides |
| Header | Draft all remaining | button in the list header, with cost line | existing | `draftRemainingAnswers` (runs detached per D-014) | "82 without a draft · about $0.98 for the next 10". The confirm says what the drafts will read (D-194 3d, `DrafterReads`) |
| Panel | Source tab | `LibraryCard` (full) | custom | snapshot entry + `content_items` | Trust chip, "Cited by claims 3 and 5", LOB, owner, used count, frozen hash, excerpt |
| Panel | Frozen set tab | list | custom | `retrieval_snapshots.source_set` | Rank, title, cited check mark; selected row highlighted |
| Panel | Registry tab | list | custom | `facts_registry` rows matched by the number check | Shows the fact behind a red number: value, source, `PendingApproval` when the overlay is pending |
| Panel | Run tab | key-value | custom | `ai_runs` for the draft | Model, tier, prompt version, tokens, cost, time |
| Panel | Actions | buttons | | | Open in library (`/content/[id]`), Send for review (Wave 2 writes a review request), Compare alternatives (Wave 2 drawer) |

## States

| State | What renders |
|---|---|
| Empty (no requirements) | "No questions yet. Extraction fills this list." with a link to Package › Requirements |
| Not drafted | Question, then an empty state with "Draft this answer" and its cost line |
| Loading | List skeleton rows; answer column skeleton for body only |
| AI job running (draft) | Body area shows `JobStatus` "Drafting 4.01 · retrieving sources" then "writing"; list row shows a spinner; other rows stay usable |
| AI job running (checks) | Checks section header shows `JobStatus` "Checking claims 4 of 6"; chips update as results land |
| Draft declined | The drafter's `cannot_complete_safely` reason in a neutral block, plus "Ask an expert" as the primary act (D-014: sources the judge scores 2 or lower are dropped) |
| Error | Inline error under the button that failed, with the message from the action result |
| Partial data | Snapshot missing (old drafts): citation pills fall back to "source" + short id; panel says "Frozen set not recorded for this version" |
| Permission-limited | Viewer sees body, checks and evidence; the action bar reads "Nikki Parker approves answers" |
| Approved | Decision banner shows; primary becomes "Edit answer"; approving again isn't offered until a new version exists |

## Keyboard

| Key | Does |
|---|---|
| J / K | Next / previous answer in the list |
| / | Filter the list |
| E | Edit the answer |
| ⌘↵ | Approve (opens the override reason when flags exist) or save while editing |
| D | Draft this answer (when not drafted) |
| C | Run checks |
| 1 to 9 | Open citation N in the evidence panel |
| ⌘\ | Toggle the evidence panel |
| Esc | Leave edit mode (asks before discarding changes) |

## Always-human rule
Answer approval is a named act here; it isn't on the rule 12 list itself, but it gates high-risk compliance and certification claims, which are. The UI enforces: no approve from the list, no bulk approve of flagged answers, an override reason that names each blocked or red flag it overrides, and the decision banner that keeps actor, time and reason visible on the answer afterwards. Nothing is rejected automatically (rule 5): flags inform, the person decides. SME questions are drafted here and dispatch is approved in Write › SME questions; nothing sends (rule 8).

## Copy
Buttons: "Draft this answer", "Draft all remaining", "Run checks", "Edit answer", "Save as version N", "Approve answer", "Approve over N flags", "Send back", "Ask an expert". Override field label: "Why this can go to the buyer as written". Decision banner: "Approved version N over <counts> · <Name>, <time>". Unverified sources row: "Every cited library item is imported and not yet reviewed. The answer can ship; each source should get an owner review."

## Open questions
- Citation verdicts per claim (green/amber/red from the judge) aren't stored on version 2 in the demo db; the claim rows show source trust until the citation check writes per-claim verdicts. Confirm with the governance module whether `claims[].verdict` is written on "Run checks".
