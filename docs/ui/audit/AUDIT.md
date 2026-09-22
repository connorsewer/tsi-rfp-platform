# UI audit: why the app feels disconnected

2026-09-22. Every route rendered at 1440 × 900 from commit `7f40ab4` against a read-only copy of the demo database (the live dev server was mid-edit and showed a build error). Full-page captures (half scale) are in `screens/`; the first screen of each is in `fold/`. Method: `improve-ui` (design language, then proven findings) and `design-review` (ranked critique), with code evidence from `src/`.

## Design language as built

- Sources: `.impeccable.md`, `src/app/globals.css`, `docs/work-orders/WO-app-shell.md`.
- Documented decisions: TSI brand tokens (Dark Blue sidebar, page `#ECEFF4`, white cards at 14 px radius), Poppins 400–700 with body at 500, governance tokens `gov-green/amber/red/blocked`, "confidence always shows its band".
- Shared owners: `components/rfp/chips.tsx` (StateChip, TrustChip, GovernanceChip, PendingApprovalChip), `components/rfp/confidence-band.tsx`, `components/rfp/workspace-header.tsx`, `components/ui/*` (12 shadcn primitives).
- Exceptions documented: none.

## The three findings that matter most (improve-ui)

| # | Problem | Evidence | Change | Confidence |
|---|---|---|---|---|
| 1 | Governance colors mean four different things. | Contract: `.impeccable.md` and AGENTS.md rule 5 reserve green/amber/red for evidence verdicts. Runtime: `confidence-band.tsx:7-9` paints low confidence red and high green; `command-center-table.tsx:112` and `workspace-header.tsx:74` paint "Unassigned" amber; `chips.tsx:55` paints "Pending approval" amber; `tier-form.tsx:69` wraps an override form in amber. See `fold/rfp-extraction.png` (red "Low" beside amber "Missing" on the same row), `fold/work.png` (amber "Unassigned", green "On track"), `fold/rfp-decision.png` (green "High" confidence beside amber "Unknown" dimensions). | One encoding: governance hues only on verdicts; confidence as neutral bars; workflow state neutral; policy as a dotted "pending approval" marker. `docs/DESIGN.md` §Governance. | High |
| 2 | No page shell: every tab re-announces itself three times and spends 330 px before content. | `workspace-header.tsx` renders a 180 px card; each tab page then renders its own H2-sized title and a 2-line intro paragraph (29 intro paragraphs with `max-w-*` in `src/app`). Breadcrumb "Drafting", tab "Drafting" and heading "Drafting" stack in `fold/rfp-drafting.png`. On `fold/rfp-drafting-registry.png` the three disagree: breadcrumb and tab say Drafting, the heading says Facts registry. | One compact RFP header (one line of facts), a stage bar, and no per-tab title. Explanations move to empty states and tooltips. | High |
| 3 | Tables are set like prose. | Body is `font-medium` (500) everywhere (`globals.css`, `@apply ... font-medium`); 50 cells use `text-[15px]`; cells wrap instead of truncating. `screens/rfp-requirements.png` is 26,648 px tall for 84 rows (about 300 px a row); `fold/content.png` shows 8 library rows per screen out of 3,520. Field names on Extraction and file names on Package are centered (`fold/rfp-extraction.png`, `fold/rfp-package.png`). | 13 px table text at 400, one line per row with truncation and a detail panel, left-aligned text, right-aligned numbers, density toggle. | High |

**Improve first:** finding 1. Nikki reads color before words. While red means "low confidence" on one tab and "the evidence contradicts this" on the next, the verdict chip, the product's core promise, can't be trusted at a glance.

## Ranked critique (design-review)

### Blocking
- **Horizontal overflow on three work screens.** `/work` renders 1,747 px wide, `/rfps/[id]/drafting` 2,485 px, `/rfps/[id]/timeline` 1,552 px at a 1440 viewport (`screens/work.png`, `screens/rfp-drafting.png`). The drafting source list and the claims block run off the right edge (`fold/rfp-drafting.png`). Fix: `min-w-0` on grid children, truncation in cells, a fixed-width evidence panel.
- **Clipped tables hide actions.** Intake's "Review" column is cut at the viewport edge (`fold/intake.png`); Policy's "Note" column is cut (`fold/policy.png`). The action a user needs is the one hidden.
- **Raw ids in user text.** The Review editor shows `[9281c018-9216-40bc-...]` citation markers inside the answer body (`fold/rfp-review.png`). Fix: render markers as numbered citation pills that open the evidence panel.

### Important
- **Card soup.** 22 files wrap content in `bg-card` rounded panels; the Decision tab renders 17 `bg-card` panels (`screens/rfp-decision.png`, 4,529 px). Cards separate what should be one reading column.
- **Three button styles for one role.** "Add RFP" and "Run extraction again" are dark filled pills, "Draft all remaining" and "Generate the plan again" are outlined, "Assign owner" and "Confirm" are gray (`fold/work.png`, `fold/rfp-drafting.png`, `fold/rfp-extraction.png`). None show a shortcut.
- **Filter vocabulary drifts.** Work uses underline tabs, Requirements and Timeline use bordered chip clouds (19 chips on Timeline, `fold/rfp-timeline.png`), Review uses a segmented control (`fold/rfp-review.png`).
- **Enum values leak.** The registry shows `verified` and `external-safe` in lowercase beside a styled "Pending approval" chip in the same column (`fold/rfp-drafting-registry.png`). Timeline chips read `package_item`, `ai_run`, `sme_question` (`fold/rfp-timeline.png`).
- **Weight hierarchy is flat.** 205 `font-semibold` against a 500 body leaves two weights 100 apart; headings, labels and values all look bold.
- **Two model-spend badges.** The top bar shows $2.49 and the RFP header shows $0.7087 with four decimals (`fold/rfp-drafting.png`).
- **The 240 px dark sidebar** takes 17% of the width for six links and a 60 px logo.
- **Evidence isn't one click away.** Citations link to the Package tab (`components/rfp/citation.tsx`), so checking a claim loses the place. The vault IA asks for evidence in a side panel.

### Polish
- Uppercase 11 px column headers with letter-spacing on every table compete with the data.
- "Model spend" and "Demo data" pills sit in the top bar on every page.
- The Next.js dev indicator overlaps the sidebar footer text (dev only).

### Strengths to keep
- Copy that tells the truth: "Nothing here approves anything. That happens in review." (Drafting), "Only a found field above the confidence bar reaches the RFP on its own" (Extraction).
- Every human act is already a form with an actor ("Confirms as nikki.parker").
- Confidence always shows its band and number, never a bare percent.
- Skip link, landmarks and visible focus rings exist from day one.

## Why it feels disconnected

Each module's builder shipped its own page against a thin shell, so every page answers the same questions (where am I, what state is this, what should I do) in its own way. Five patterns do most of the damage:

1. Color carries no stable meaning (finding 1).
2. There's no shared page frame, so every tab restarts with a header card, a title and a paragraph (finding 2).
3. Density is set for reading, applied to scanning (finding 3).
4. Each list invents its own filter, chip and button (the Important section).
5. Evidence lives on another tab instead of beside the claim, so the product's main idea, "every AI output shows its evidence", costs a navigation every time.
