# Shell

Every route except `/r/[review_id]` · Wave 1 · Replaces `components/shell/*`, `app/layout.tsx` chrome, `components/rfp/workspace-header.tsx`, `app/rfps/[rfp_id]/active-tab.tsx`

## Job
Give every page the same frame, so a user always knows where they are, what's theirs to do, and where the evidence is.

## Users and the act it leads to
Everyone. The shell leads to no act itself; it gets people to the queue (Today), to a record, and to the evidence panel in one move.

## Layout

```
┌ rail ─────────────┬ top bar ───────────────────────────────────────────────────────────────┐
│ [TSI] Signet      │ RFPs › SGI RFP 26-26        Search ⌘K · Feedback · Ask Signet ⌘J        │
│ ▣ Today        8  ├────────────────────────────────────────────────────────────────────────┤
│ ◫ RFPs         3  │ (RFP routes only) RfpHeader, one row: name · Due in 3 days · tier ·     │
│ ⊡ Intake       4  │   entity · Your next step: … → · The RFP · More · Export                │
│ ▥ Library      1  │   Overview  ①Triage ②Plan & assign ③Draft 1 of 83 ④Review ⑤Submit ⑥Debrief  Activity │
│ ◎ People          │   Answers  Document  Library used  …                                             │
│ ◔ Insights        │────────────────────────────────────────────────────────────────────────│
│ ⚙ Settings        │ page                                                                    │
│ Your RFPs …       │                                                                         │
│ ───────────────── │                                                                         │
│ NP Nikki Parker   │                                                                         │
└───────────────────┴────────────────────────────────────────────────────────────────────────┘
```

Rail: navigation with live counts. Top bar: breadcrumb and the palette trigger. RFP header and stage bar: only under `/rfps/[id]/*`. Page slot. Evidence panel: optional, resizable 320 to 560 px, opened by `?ev=`.

## Elements

| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Rail | Logo | `next/image` | `public/brand/` (add `tsi-primary-black.png`, height 18, width computed) | | Set one dimension only (CLAUDE.md rule) |
| Rail | Places with counts (`NAV_PLACES`, `lib/shell/nav.ts`) | `AppShell` on shadcn `sidebar` | shadcn base-nova | Today = the actor's open acts (Today's Needs me); RFPs = active `rfp_opportunities`; Intake = `intake_events.state = received`; Library = what waits under Library › From RFPs (D-171); People, Insights and Settings carry no count. Policy is a Settings tab | Count is bold when it's the viewer's work |
| Rail | Your RFPs (sidebar v2) | `RailRow` in `components/shell/rail.tsx` | custom | `railRfps` (`lib/shell/rail-rfps.ts`) on `ShellState`: live RFPs the person leads, owns or writes on, or has an open act of their own on (Today's `mine`); at most 5. A super admin's group is "Live RFPs": the 5 live RFPs that need them most (Connor, 2026-10-12) | Sorted by the earliest act group of the person's (overdue, due today, this week, later, anytime; `waiting` doesn't count), then their other RFPs, then deadline, then name. Each row: short name and the deadline in Today's due words. Links to `/rfps/<id>`. On that RFP's pages the row is the one `aria-current` and the RFPs place isn't. A practice RFP shows only to its maker while live; sent and closed bids never show |
| Rail | Conversations (sidebar v2) | `RailRow` | custom | `conversationsFor(…, 4, { pinnedFirst: true })` on `ShellState`, owner only | Pinned first, then newest. A row opens the conversation in the dock with `?ask=<id>` and the page stays put (C3). Not read or rendered while Ask is off |
| Rail | Row dot | `span[data-waiting]` | custom | an overdue or due-today act of the person's on the RFP; `waitingConversations` for a conversation (Needs you, or a card nobody pressed) | The rail's one marker, `activity` blue, hidden from the accessibility tree; the row's name says ", something is waiting for you" (the Ask button's words). A running turn shows nothing here |
| Rail | Footer: actor, density, theme | `avatar`, `dropdown-menu` | shadcn | `DEMO_ACTOR_ID` from `src/lib/shell/actor.ts`, `people.name` | Density (comfortable/compact) and theme (Wave 2) saved in a cookie so SSR renders the right size |
| Top bar | Breadcrumb | `breadcrumb` | shadcn | `SEGMENT_LABELS` in `components/shell/nav.ts` | RFP segment shows the short name (solicitation number when present) |
| Top bar | Palette trigger | `CommandPalette` (shadcn `command`, cmdk) | cmdk | RFPs, requirements of current RFP, top-8 library title matches, page acts | ⌘K anywhere; IA.md lists groups |
| Top bar | Demo data marker | `tag` | custom | env or setting | Only when the db is the demo db; right of the palette. Model spend leaves the top bar (goes to Settings and RfpHeader) |
| RFP | RfpHeader | custom | | `rfp_opportunities` (name, support_tier, line of business, submission_deadline + timezone) | One row since PR 3: the RFP's name, tier, line of business, the deadline chip (relative time, D-290; Late is an ink chip, D-288) and the Your next step chip (D-289). No facts line: the deal owner, the decision and model spend live in The RFP on Overview |
| RFP | Assign owner | `combobox` in `popover` | shadcn | `people` | Existing `components/work/owner-form.tsx` action; this is an always-human act only when it changes the accountable owner, so it records actor and time |
| RFP | StageBar | numbered stepper, links | custom | `src/lib/rfp/stages.ts` | Overview, then Triage, Plan & assign, Draft, Review, Submit, Debrief, then Activity (DESIGN rule 4). The drafted count rides on Draft ("1 of 83 drafted"). The current stage is a blue disc, the viewed one underlined. The stage bar keeps the working line (a running or stopped step); the one move is the Your next step chip in the header since D-289, quiet grey words on the page it names (rule 3) |
| RFP | SubNav | `SubNav`, underline tabs | custom | `stages.ts` `sub` | Its own row under the stages, tabs only, no actions slot; a view's acts live in that view's ListToolbar. Triage: Files and checks, Requirements, Fields, Decision. Plan & assign: Plan, Buyer Q&A. Draft: Answers, Document, Library used, Facts registry, Proposal, and Compliance matrix only while the RFP has one (D-298). Review: To approve, Expert questions, Reviewer packets, Final QA. Submit: Export, Exhibits, Checklist |
| Panel | EvidencePanel | custom on `resizable` | custom | `?ev=kind:id[:locator]` via nuqs | Kinds: `chunk` (document_chunks + package_items, page/cell locator highlighted), `item` (content_items, LibraryCard), `fact` (facts_registry), `run` (ai_runs provenance: model, tier, prompt version, tokens, cost), `event` (workflow_events row) |
| Global | Toaster | `sonner` | shadcn | | Bottom right, 4 s, Undo action where the server action supports it |
| Global | JobTray | `JobStatus` + `popover` | custom | `jobs` where status in (queued, running) | Top bar right; appears only while a job runs |
| Global | Skip link, landmarks | | | | Keep today's skip link; `nav`, `header`, `main`, `aside[aria-label=Evidence]` |

## States

| State | What renders |
|---|---|
| Empty (no RFPs, empty library) | Shell renders normally; counts hide instead of showing 0 except Inbox and Review |
| Loading | Rail and top bar are static server markup; only the page slot streams (`loading.tsx` per segment, skeleton rows) |
| AI job running | JobTray shows "Extracting SGI 26-26 · 3 of 8 windows" with `loader-circle` in activity blue; finishing fires a toast with a link |
| Error | `error.tsx` per segment keeps the shell; message names what failed and a Retry (`retry` prop in Next 16) |
| Partial data | RfpHeader shows "Not extracted" for missing deadline in text-secondary with a link to Package › Fields |
| Permission-limited | Leadership viewer: rail hides Intake and Admin; acts in pages render as "Nikki Parker decides" lines, not disabled buttons |
| Below 1024 px | Rail becomes a `sheet` (menu button in top bar); evidence panel becomes a bottom `drawer` |

## Keyboard

| Key | Does |
|---|---|
| ⌘K | Command palette |
| [ | Collapse or expand the rail |
| ⌘\ | Toggle the evidence panel (reopens the last evidence) |
| G then T / R / L / I | Go to Today, RFPs, Library, Intake |
| 1 to 6 (inside an RFP, focus not in a field) | Triage, Plan & assign, Draft, Review, Submit, Debrief |
| ⌘⇧D | Density toggle |
| ? | Shortcuts dialog |
| Esc | Close the topmost overlay; closes the panel when focus is in it |

## Always-human rule
The shell renders the actor on every page (rail footer) so every "Records as" line has a visible source. The owner assignment in RfpHeader records actor and time. The shell never renders a primary act itself.

## Copy
Rail labels: Today, RFPs, Intake, Library, People, Insights, Settings. Palette placeholder: "Search RFPs, answers, acts". Evidence panel empty: "Select a citation, a claim or a source to see its evidence here."

## Open questions
- Theme toggle placement waits for dark mode (Wave 2).
- Real sign-in replaces `DEMO_ACTOR_ID` after Friday (content design section 9b); the rail footer is where the account menu lands.
