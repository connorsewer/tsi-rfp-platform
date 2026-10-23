---
version: alpha
name: Signet
description: Design language for Signet (formerly TSI RFX), the answer library and RFP workflow tool used by TSI's RFP team. Light theme is the default; dark values are in the Themes table.
colors:
  gray-0: oklch(1 0 0)
  gray-25: oklch(0.988 0.002 257)
  gray-50: oklch(0.975 0.003 257)
  gray-100: oklch(0.955 0.004 257)
  gray-200: oklch(0.925 0.006 257)
  gray-300: oklch(0.87 0.008 257)
  gray-400: oklch(0.72 0.012 257)
  gray-500: oklch(0.54 0.015 257)
  gray-600: oklch(0.47 0.018 257)
  gray-700: oklch(0.37 0.022 257)
  gray-800: oklch(0.28 0.03 257)
  gray-900: oklch(0.21 0.04 257)
  ink: oklch(0.235 0.075 257)
  blue-50: oklch(0.97 0.013 256)
  blue-100: oklch(0.935 0.04 256)
  blue-500: oklch(0.66 0.165 256)
  blue-600: oklch(0.55 0.19 258)
  blue-700: oklch(0.48 0.18 259)
  canvas: oklch(0.965 0.005 257)
  paper: oklch(0.93 0.006 257)
  background: "{colors.canvas}"
  surface: "{colors.gray-0}"
  surface-subtle: "{colors.gray-50}"
  surface-hover: "{colors.gray-100}"
  surface-selected: "{colors.blue-50}"
  border: oklch(0.905 0.007 257)
  divider: oklch(0.94 0.005 257)
  border-strong: "{colors.gray-300}"
  text: "{colors.gray-900}"
  text-secondary: "{colors.gray-600}"
  text-tertiary: "{colors.gray-500}"
  primary: "{colors.ink}"
  primary-hover: oklch(0.3 0.08 257)
  on-primary: "{colors.gray-0}"
  link: "{colors.blue-600}"
  focus: oklch(0.6 0.18 257)
  selection: "{colors.blue-100}"
  blue-soft: oklch(0.95 0.024 256)
  blue-text: "{colors.blue-700}"
  on-you-chip: "{colors.gray-0}"
  activity: "{colors.blue-600}"
  gov-supports: oklch(0.5 0.13 150)
  gov-supports-bg: oklch(0.965 0.035 150)
  gov-supports-border: oklch(0.83 0.08 150)
  gov-unverified: oklch(0.53 0.12 65)
  gov-unverified-bg: oklch(0.97 0.03 85)
  gov-unverified-border: oklch(0.85 0.09 80)
  gov-contradicts: oklch(0.52 0.19 27)
  gov-contradicts-bg: oklch(0.965 0.013 20)
  gov-contradicts-border: oklch(0.84 0.08 27)
  gov-blocked: oklch(0.3 0.09 27)
  on-gov-blocked: oklch(1 0 0)
  gov-neutral: "{colors.gray-600}"
  gov-neutral-bg: "{colors.gray-100}"
  gov-neutral-border: "{colors.gray-300}"
  id-violet: oklch(0.47 0.13 290)
  id-violet-bg: oklch(0.955 0.023 290)
  id-violet-dot: oklch(0.62 0.13 290)
  id-teal: oklch(0.47 0.08 195)
  id-teal-bg: oklch(0.955 0.03 195)
  id-teal-dot: oklch(0.62 0.1 195)
  id-orchid: oklch(0.47 0.13 335)
  id-orchid-bg: oklch(0.955 0.03 335)
  id-orchid-dot: oklch(0.62 0.13 335)
  id-cyan: oklch(0.47 0.09 225)
  id-cyan-bg: oklch(0.955 0.029 225)
  id-cyan-dot: oklch(0.62 0.11 225)
  id-slate: oklch(0.47 0.03 257)
  id-slate-bg: oklch(0.955 0.008 257)
  id-slate-dot: oklch(0.62 0.03 257)
typography:
  sans:
    fontFamily: Geist
  mono:
    fontFamily: Geist Mono
  label-xs:
    fontFamily: Geist
    fontSize: 11px
    lineHeight: 14px
    fontWeight: 500
  meta:
    fontFamily: Geist
    fontSize: 12px
    lineHeight: 16px
    fontWeight: 400
  table:
    fontFamily: Geist
    fontSize: 13px
    lineHeight: 18px
    fontWeight: 400
  body:
    fontFamily: Geist
    fontSize: 14px
    lineHeight: 20px
    fontWeight: 400
  reading:
    fontFamily: Literata
    fontSize: 15px
    lineHeight: 24px
    fontWeight: 400
  title-sm:
    fontFamily: Geist
    fontSize: 16px
    lineHeight: 22px
    fontWeight: 600
  title:
    fontFamily: Geist
    fontSize: 18px
    lineHeight: 24px
    fontWeight: 600
    letterSpacing: -0.005em
  rfp-title:
    fontFamily: Geist
    fontSize: 22px
    lineHeight: 28px
    fontWeight: 600
    letterSpacing: -0.01em
  page-title:
    fontFamily: Geist
    fontSize: 24px
    lineHeight: 30px
    fontWeight: 600
    letterSpacing: -0.015em
  figure:
    fontFamily: Geist
    fontSize: 28px
    lineHeight: 32px
    fontWeight: 600
    letterSpacing: -0.01em
    fontFeature: '"tnum"'
  figure-lg:
    fontFamily: Geist
    fontSize: 30px
    lineHeight: 36px
    fontWeight: 600
    letterSpacing: -0.015em
    fontFeature: '"tnum"'
  code:
    fontFamily: Geist Mono
    fontSize: 12px
    lineHeight: 16px
    fontWeight: 400
rounded:
  xs: 4px
  sm: 7px
  md: 12px
  lg: 16px
  full: 9999px
spacing:
  "0": 0px
  "1": 4px
  "1h": 6px
  "2": 8px
  "3": 12px
  "4": 16px
  "5": 20px
  "6": 24px
  "8": 32px
  "10": 40px
  "12": 48px
  row: 36px
  row-compact: 28px
  control: 32px
  control-compact: 28px
  rail: 216px
  shell-inset: 8px
  gutter: 28px
  card-gap: 16px
  section-gap: 40px
  content-max: 1200px
  side-column: 330px
  rail-collapsed: 52px
  topbar: 44px
  evidence-panel: 400px
  measure: 68ch
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 10px
    typography: "{typography.table}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 10px
  button-ghost:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    height: 32px
  chip-gov-supports:
    backgroundColor: "{colors.gov-supports-bg}"
    textColor: "{colors.gov-supports}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-unverified:
    backgroundColor: "{colors.gov-unverified-bg}"
    textColor: "{colors.gov-unverified}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-contradicts:
    backgroundColor: "{colors.gov-contradicts-bg}"
    textColor: "{colors.gov-contradicts}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-blocked:
    backgroundColor: "{colors.gov-blocked}"
    textColor: "{colors.on-gov-blocked}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-neutral:
    backgroundColor: "{colors.gov-neutral-bg}"
    textColor: "{colors.gov-neutral}"
    rounded: "{rounded.xs}"
    height: 20px
  state-pill:
    backgroundColor: "{colors.gray-100}"
    textColor: "{colors.gray-700}"
    rounded: "{rounded.full}"
    height: 20px
  state-pill-mine:
    backgroundColor: "{colors.blue-50}"
    textColor: "{colors.blue-700}"
  table-row:
    height: "{spacing.row}"
    typography: "{typography.table}"
  table-row-compact:
    height: "{spacing.row-compact}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: 32px
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  card-header:
    backgroundColor: "{colors.surface-subtle}"
    typography: "{typography.table}"
  identity-tag:
    rounded: "{rounded.sm}"
    height: 22px
    typography: "{typography.meta}"
  icon-tile:
    rounded: "{rounded.sm}"
    size: 30px
  evidence-panel:
    backgroundColor: "{colors.surface}"
    width: "{spacing.evidence-panel}"
  rail:
    backgroundColor: "{colors.canvas}"
    width: "{spacing.rail}"
---

# Signet design language

## Overview

Signet is a work instrument for the few people who read RFPs, check claims and sign their names to decisions all day, plus the experts who drop in to review one item. The interface is calm and structured so dense work reads at a glance: containers say what belongs together, colour says what kind of thing something is, and size says what leads. Evidence keeps the loudest marks. It's dense where the work is comparing rows (a long requirement list, a table picked for bulk work) and roomy where the work is reading (the Library's entries, an entry, a draft) and everywhere else, and it explains itself to a new person until they say they've got it. Every AI output shows its evidence next to it. Every human decision is a named act with a form, an actor and a reason. The product is not a marketing surface: no gradients, glass, emoji or decorative motion on work screens.

TSI's brand rules don't bind this app (Connor, 2026-09-22). Two TSI colors stay as anchors: Dark Blue as the ink of primary actions and Bright Blue as the color of focus, selection and live system activity. The Signet mark sits in the rail (D-227): two quarter-circles and two squares on a 2×2 grid, every corner 3.5 on a 64 grid, the top-right square in `blue-600`, the rest in `ink`, so it follows the theme. `components/brand/signet-mark.tsx` draws it; the favicon, home-screen icon and the SVG in `public/brand/` share its geometry. Smallest use is 16 px as an ink tile, 18 px bare. Under it, a TSI row (TSI's own symbol on a `surface` tile, "TSI", "RFP responses") says whose workspace this is and opens Settings › Organization; the collapsed rail keeps the tile. Sign-in reads "Signet | tsi" with TSI's wordmark. The TSI logo stays on the proposals the app builds for buyers, and Settings › Organization shows it as the proposal cover draws it.

## The screen rules (D-198, D-206)

Twenty rules from the UI polish audit of 14 Oct 2026 (two independent audits and an adversarial review against the running app), amended by the visual system of D-206 (colour for names and kinds, cards, a type ladder, guidance that stays until hidden). They win over anything older in this file; the sections below are written to agree with them. Every screen is on D-206: a screen that still follows the older look is a defect. Each page is listed in `src/lib/design/v2-coverage.ts`, and `v2-coverage.test.ts` holds the tree to it: every page is listed, a page marked v2 is in no baseline, and nothing new hand-builds a card, adds a second card component, lays sections flat on the panel, or takes a colour or a shadow from outside the theme. `scripts/design-shots.ts` takes a wave's screenshots (light and dark, 1280 and 400) for its review.

1. **Page frame.** Every page starts with one title row: a 24 px `page-title` with no tile of its own (the breadcrumb carries the place's icon, rule 16; an RFP's name is 22 px `rfp-title`), one line of secondary facts, and actions on the right. No intro paragraphs and no banner above the header. A place's landing page (Today, RFPs, Intake, Library, Insights, People, Settings) shows its guidance strip while guidance is on: one `blue-soft` line under the title row saying what the place is for, with the place's icon tile, "Take the tour" and Hide. It stays until the person presses Hide or turns guidance off, and for 14 days at most from when it first showed to that person, kept as a per-person stamp (D-206). A page with a guidance strip has no intro sentence. Pages inside an RFP never show a hint; the RFP's More menu offers "How this stage works", which opens the stage's tour card.
2. **RFP header.** Two rows at every width. The name row holds the name, the tier, the line of business or entity as an identity tag (D-206), the More menu (Rename lives there) and Export. The facts line holds the deadline with timezone and countdown, the owner, the decision and The RFP, on one line that never wraps; below @xl it keeps the deadline and The RFP. The name takes one line from @3xl up (the title holds the whole name) and two below. The header holds no counts (The RFP shows no file or requirement tally) and no inline acts: the owner is a plain value, and approvals live on Overview and in Review. Folded on scroll, the name row keeps the days left.
3. **Your move.** One "your move" line per RFP, in the stage bar: from `@4xl` at the inline end of the stage's views row, narrower on its own line above the views (on a page with no views row, right of the stages where both fit, else its own line). It is hidden on the page whose primary act it names: Overview (its Your move card) and Plan & assign (its own button). Hidden, it keeps its room (invisible, not removed), so the frame holds still across a stage's views. The header and the drawer trigger carry no dot or count for it; the drawer lists what needs the person. Overview may also show the move as a card at the top of its side column, with the act's button. Something that is the person's (assigned to them, or an act only their role can take, as Today's Needs me lists it) and overdue carries a filled blue "Overdue" chip (`blue-600` with `on-you-chip` text); nothing else is a filled blue chip, and overdue work that isn't theirs stays a 600-weight word (D-206).
4. **Stage bar.** The stages are a numbered stepper: a finished stage (done by D-200's `stageProgress` test) is an ink disc with a check; a stage behind the current one whose own act still waits keeps an outlined disc and says "1 open" (D-200); the current stage is a blue disc with its number; a later stage is an outlined disc. A 2 px line joins them and is ink up to the current stage (D-206). The stage bar never clips a label, and folds only as far as its pane needs, in steps: first Overview and Activity to their icons, then the stages' counts, then the other stages' labels (each folded stage keeps its marker, with the name in a tooltip and the accessible name). The blue disc says where the RFP is; the underline says what is on screen, and a stage on screen that isn't the current one says so in its tooltip. The stage on screen and the stage the RFP is in always keep their labels; at 1,280 with the rail open nothing folds past the first step. Where even that won't fit (a phone), the bar scrolls with an edge fade while anything is out of view, and the stage and the view on screen are scrolled into view. A stage's views stay on their own row under the stages. A count on a stage says what it counts when it could be read as another count.
5. **Shell beside Ask.** When the dock opens and the page pane would fall under 640 px, the rail folds to 52 px and unfolds when the dock closes. A fold or unfold the person makes while the dock is open wins until it closes.
6. **One fact, one place.** A fact appears once per screen. The header owns the deadline, owner and decision; the stage bar owns stage progress. A section repeats a header fact only to add who, when or what changed. A tile that restates a header fact is not drawn. The drafted count lives in the stage bar: Draft's pages say what is left in their own count line ("82 not drafted") and never "x of y drafted".
7. **Norms and exceptions.** A column or list says its norm once, in the count line above it, and marks only the rows that differ. In a verdict column the majority verdict is a quiet word in tertiary text, with the chip's icon and word in its accessible name; only the other rows carry the chip (`TableNorm` and `usualOf` in `src/components/ui/table.tsx`). A facet with one value is not drawn. A repeated act is drawn at most once per row, as one quiet text link; its batch form sits once above the list with its cost beside it.
8. **Weight.** Three weights. 400 for content and meta, table cells and confidence band words included; 500 for the labels of controls (buttons, tabs, the rail's items, pills, chips, tags and a menu's rows) and for the one title cell of a row or list item, the cell a person scans by; 600 for page, section and card titles and for a value that differs from its neighbours (an item waiting on a person, an overdue word, a number that disagrees). Never 500 on running text or any other table cell.
9. **Submit and confirm buttons.** Never disabled and never hidden for missing input. At rest the button stands alone. Pressed early (a click or ⌘↵), the form is not sent: one line beside the button (under it where the bar wraps) says what is missing as a `FormError`, the field is marked `aria-invalid` and takes focus, and the line clears when the input is complete.
10. **Buttons.** Primary (ink), secondary (bordered), ghost. One primary and at most one secondary per region; further acts go in the region's More menu. Labels are verbs plus objects. An act has one name and, per region, one entry. Destructive acts are secondary buttons that open a confirmation naming the consequence. A page's primary is its own act: while that act is blocked the primary stays and its press names what is missing (rule 9), and the route to the blocker is a link, never a primary that navigates away. One exception: an always-human act that a written condition can carry past its blockers (Authorize submission) stays pressable but drops to secondary, with no ⌘↵, and a line beside it says how to go past them; it becomes the primary again once nothing blocks.
    `PageHeader` takes `primary`, `secondary` and `more` (the items of one `MoreMenu`) and `EmptyState` takes one act and one `secondary`, so neither can draw a third button. Which state of a view carries the ink primary (D-253):

    | View | Primary, and when | Secondary |
    |---|---|---|
    | Intake | Decide the oldest of N, always | New intake (Mailbox acts in More) |
    | Library › Entries | None: opening an entry is the act | Draft an answer (Add and Export in More) |
    | Triage › Files and checks | Confirm checks, until attested and again when files arrive after it | Confirm checks again, once attested |
    | Triage › Fields | Fill the missing ones, while any field is missing | None; confirming is per row |
    | Go/no-go summary | Make summary, until the first version exists | Refresh, after |
    | Submit › Exhibits | Upload files, while the RFP has none | Upload files in the toolbar once some exist |
    | Draft › Answers, no draft yet | Draft this answer | Write it yourself ("Ask an expert" is a quiet link in the acts row) |
    | Settings › Agents | Make key, once, on the New key card | None |

11. **Keyboard hints.** A `kbd` hint is drawn in four places only: the top bar's Search and Ask triggers, the one primary submit on a screen (⌘↵), the shortcuts sheet, and Tab on Ask's suggested text. Exactly one control on a screen shows ⌘↵. Every other shortcut, single letters and number keys included, still works, is named in its control's tooltip ("Draft this answer · D") and is listed in ?. No key rows or key sentences on a page.
12. **Governance hues.** Green, amber, red and the blocked slab appear only on evidence and governance verdicts. A blocked verdict is always the filled slab with `octagon-x`, alone or in a roll-up. A count, a job state, a schedule, a link that is not a verdict and a suggestion never take a verdict hue. A suggestion keeps its dashed edge and the word "suggested". The identity hues (Colors) mark names and kinds only and never stand in for a verdict.
13. **Dashed edge.** A dashed border means a suggestion waiting on a person and nothing else. Empty inputs, drop zones and placeholders use solid borders.
14. **Empty states and empty frames.** One sentence of what is missing and one act, left-aligned at the content's start in body text, never centred. A list and its detail never show two empty states at once. A card with nothing to show keeps its header band and puts its sentence and act inside, led by the section's icon tile, so a new RFP shows where things will appear. A chart with nothing to show is not drawn: the run chart draws once a plan exists, and before that its card holds the sentence. One component draws every empty state (`EmptyState`, `src/components/tsi/empty-state.tsx`): icon tile, one sentence, one act, bare on a page or inside a card body; a card never collapses to its band with "None yet" in the count slot. A view that waits on an earlier step (Review's To approve and Final QA before anything is drafted) shows one gated line with the way back as its act ("Nothing to approve until answers are drafted. Go to Draft").
15. **Headings.** The page title (`page-title`, 24; an RFP's name `rfp-title`, 22) is the largest heading on a work screen. Section titles use `title-sm` (16); in a Workbench the item's title is `title-sm` and its sections are `table` 600 labels (see Components › Workbench); a card's title in its header band is `table` at 600, with its count in tertiary text at the band's inline end. `title` (18) is for dialog and sheet titles only. No body heading repeats its tab's name, a view with one section has no heading, and content without a section number does not sit in the numbered column. Sections own their separators.
16. **Views and filters.** Views that are pages are underline tabs (a row that scrolls fades at the edge where a tab is out of view); the segmented track only filters. A list's count sits on its own line above its toolbar. A filter toolbar is one row: views, facet menus, Find, then secondary acts at the inline end; it never wraps, Find gives up width first and then a track becomes a select. Below a tablet's width the toolbar is two rows at most: the views and facets, then Find with the first act; every act past the first waits in the toolbar's More (`useToolbarAct`). A toolbar with no Find is one row, the acts at its end. The count line stays one line: in a narrow pane what doesn't fit folds into an info `Tip` at its end, and an act it held moves to the toolbar's More. One component draws it (`ListToolbar`, with `FindField`: "Find…" in the field, what it finds in its accessible name; `src/components/tsi/list-toolbar.tsx`). A view with no rows is not a segment (Requirements' "Forms and exhibits" shows once there is one). A segmented track or chip row fits on one line in its pane; where it would wrap, it renders as a select that names the current choice and its count. A toggle is an item in a facet menu, never a bordered button. The Library's, Insights' and Settings' views sit in one tab row under the top bar; the page title names the view, the breadcrumb is always Place › (record), drawn on landing pages too, and carries the place's icon, and every page under a place keeps its tab row (a library entry keeps the Library row with Entries lit).
17. **Explanations.** A sentence that explains how the app works appears once, where the act is, one line at most. Longer explanations live in the tour card or in a `Tip` behind an info icon beside the heading they explain. Anything shown to teach a new person (a guidance strip, the welcome, Ask's empty-state note) stays until they hide it or turn guidance off, and for 14 days at most. While guidance is on, a card's header band may carry one tertiary line on what the section is for. "Hide guidance" in the rail footer turns all of it off at once and "Show guidance" brings it back (D-206).
18. **Figures.** KPI numbers use `figure` (28) with the denominator in 15 px tertiary text; `figure-lg` (30) is for the Insights tiles and the Overview's recorded decision. A tile with no value yet shows "None yet" in tertiary text at title size, never a dash glyph.
19. **Narrow panes.** Beside Ask and on a phone the header keeps its two rows (on a phone the name row may wrap, the name taking two lines), the stage bar folds by rule 4 and toolbars follow rule 16: below a tablet's width the toolbar is two rows, filters, then find and acts. `tests/e2e/narrow.spec.ts` guards every page at 560 docked and at 390.
20. **Hit areas.** Every control a person presses has a hit area of at least 24 by 24 px; on the expert packet, at least 44 by 44 px, even when the visible chip is smaller. The packet's instruction ("Read the answer and its sources, then record what you think") is body size; the privacy and closing facts follow as a short list; a count chip carries its word ("1 blocked").

## Colors

The palette is a cool gray ramp on TSI's blue hue (257) at very low chroma, one ink, one blue, four reserved governance hues and five identity hues for names and kinds (D-206).

- **Surfaces.** Two planes. `canvas` (`background`) is the ground: the rail and the window's edge. The work sits on `surface`: one work panel, and inside it cards. `surface-subtle` is the well: a card's header band, a table header, a properties block and the system's read. `border` edges a card or panel; `divider` separates rows inside one. `paper` is the canvas behind the buyer's file and the Document, where the page is a white sheet.
- **Text.** `text` for content, `text-secondary` for labels and metadata, `text-tertiary` only for hints on `surface`, `surface-subtle` or `canvas` (4.5:1 or better). Never lighter.
- **Ink is the action color.** Primary buttons use `primary` (TSI Dark Blue). One primary button per region.
- **Blue has one job:** you and now. It marks focus rings, selected rows, links, the "your move" dot and card, the current stage, the guidance strip (`blue-soft`), Today's icon tile (Today is the person's now), running AI jobs, and the filled "Overdue" chip on something that is the person's (rule 3). It never fills a button. Text on `blue-soft` (the guidance strip's "Take the tour") uses `blue-text` (`blue-700`), because `link` on `blue-soft` is 4.29:1. A selection is never shown by hue alone: it also carries the 2 px inset or the white pill. A link inside a sentence is underlined at rest, because against secondary text the hue alone is under 1.5:1; one standing alone (a row, a list of files, Download .xlsx) underlines on hover.
- **The focus ring reads on every surface it can land on.** `focus` passes 3:1 on `surface`, `background`, `surface-subtle` (the rail), the segmented track and `surface-selected` in both themes, and the checker tests all five pairs. A ring is never clipped by a scroller: a control inside an `overflow` track gets the room its ring needs.
- **Signet's mark at work is not a colour signal.** On Ask's working line and on the Ask Signet button while a turn runs out of sight, the mark's pieces breathe; the button's mark is one colour (the text colour) then, never blue. Its blue square appears on the button only while something in Ask waits on the person (D-228).
- **Identity hues name things; they never judge them.** Violet, teal, orchid, cyan and slate (`id-*`, each with a `-bg` tint and a `-dot`) mark what kind of thing something is: a line of business or entity, a requirement's kind (Question violet, Instruction cyan, Boilerplate and Heading slate, on the table and on the file's highlights alike), a kind of work on Today (intake teal, decisions violet, people and assignments cyan, library orchid, files slate), a place's icon tile, and a person's avatar. Each is a tinted tag, tile or avatar with its word or initials, never colour alone. They never mark a state, a schedule, a confidence, a count or a verdict, and the hues stay clear of the governance angles (150, 65 to 85, 27) and of blue (257). Who owns which hue, so one hue never means two things in one view: requirement kinds own violet (Question), cyan (Instruction) and slate (Boilerplate, Heading); a line of business or entity takes teal or orchid, in a fixed order from `src/lib` so a value keeps its hue everywhere, and any value past those two falls back to slate; a place keeps its own tile hue in the rail and on its page title; an avatar hashes the person's id across all five.
- **Governance hues are reserved.** `gov-supports` (green), `gov-unverified` (amber), `gov-contradicts` (red) and `gov-blocked` (the dark slab) appear only on evidence and governance verdicts: claim citations, number checks, trust status, gate dispositions, conflicting extractions and rule blocks. Workflow state, schedule, confidence, tier, ownership, policy status and form errors never use them.
- **Errors in forms** use `gov-contradicts` text with an icon and a message, because a failed submit is the system disagreeing with the input. It's the only non-verdict use, and it always carries words and the icon (`FormError`, never a bare red sentence). Everything else that is not a verdict or an identity stays neutral: an RFP's outcome (won, lost), a debrief mark (reuse, rework), workflow state (a status icon that fills as work moves, in ink), a field a person confirmed (a named decision chip), a stale card, an overdue date that isn't the person's, a client-name warning, and a delete button (secondary, with a confirmation).

Contrast is checked by `docs/ui/check-contrast.py src/app/globals.css`: every text pair passes 4.5:1 in both themes (tertiary text on a governance background included). The D-206 pairs, measured on the values above: `text-tertiary` on `canvas` 4.57:1, on `surface-subtle` 4.71:1, on `surface` 5.06:1; each identity hue on its tint at least 5.2:1 light and 8.2:1 dark; `on-you-chip` on `blue-600` 4.98:1, and the dark chip's oklch(0.18 0.03 257) on dark blue 8.15:1; `blue-text` on `blue-soft` passes where `link` (4.29:1) does not. The checker carries these pairs, with canvas, paper and divider, since D-206 batch 1. Focus passes 3:1 on all five surfaces above, and every color sits inside sRGB.

## Themes

Light is the default. Dark is built under `:root[data-theme="dark"]` in `src/app/globals.css`, with dark values for every token a component can reach (primitives, shadows, chart and data colors, diffs, governance, focus, selection). The theme menu in the rail footer offers System, Light and Dark and saves the choice per browser; an inline script in the root layout sets `data-theme` before first paint and follows `prefers-color-scheme` while the choice is System.

**The browser's own bars match the window's edge (D-230).** On a phone the work panel runs edge to edge, so the page behind the status bar and Safari's toolbar is the surface, not the canvas, and the `theme-color` tag says the same; from 1,024 px up it is the canvas, where the panel sits inset. The tag follows the theme menu, not only the OS (`EDGE_COLOR` in `src/components/shell/theme.ts`). A page that stands on the canvas at every width (sign-in, a review link) keeps the canvas.

| Token | Light | Dark |
|---|---|---|
| canvas (background) | oklch(0.965 0.005 257) | oklch(0.15 0.01 257) |
| paper | oklch(0.93 0.006 257) | oklch(0.24 0.014 257) |
| surface | oklch(1 0 0) | oklch(0.2 0.014 257) |
| surface-subtle | oklch(0.975 0.003 257) | oklch(0.225 0.014 257) |
| surface-hover | oklch(0.955 0.004 257) | oklch(0.25 0.016 257) |
| surface-selected | oklch(0.97 0.013 256) | oklch(0.29 0.05 258) |
| border | oklch(0.905 0.007 257) | oklch(0.3 0.016 257) |
| divider | oklch(0.94 0.005 257) | oklch(0.26 0.014 257) |
| border-strong | oklch(0.87 0.008 257) | oklch(0.37 0.018 257) |
| input (field, radio and checkbox edge) | border-strong | oklch(0.5 0.016 257), 3:1 on the card |
| text | oklch(0.21 0.04 257) | oklch(0.95 0.005 257) |
| text-secondary | oklch(0.47 0.018 257) | oklch(0.75 0.012 257) |
| text-tertiary | oklch(0.54 0.015 257) | oklch(0.66 0.014 257) |
| primary | oklch(0.235 0.075 257) | oklch(0.93 0.01 257) |
| on-primary | oklch(1 0 0) | oklch(0.2 0.03 257) |
| link, activity | oklch(0.55 0.19 258) | oklch(0.74 0.13 255) |
| focus | oklch(0.6 0.18 257) | oklch(0.7 0.15 256) |
| blue-soft | oklch(0.95 0.024 256) | oklch(0.3 0.06 258) |
| id-* / bg / dot (h = 290, 195, 335, 225; slate 257 at low chroma) | oklch(0.47 0.08–0.13 h) / oklch(0.955 0.023–0.03 h) / oklch(0.62 0.10–0.13 h) | oklch(0.84 0.08 h) / oklch(0.3 0.05 h) / oklch(0.7 0.1 h) |
| gov-supports / bg | oklch(0.5 0.13 150) / oklch(0.965 0.035 150) | oklch(0.78 0.14 150) / oklch(0.27 0.05 150) |
| gov-unverified / bg | oklch(0.53 0.12 65) / oklch(0.97 0.03 85) | oklch(0.82 0.13 80) / oklch(0.28 0.05 75) |
| gov-contradicts / bg | oklch(0.52 0.19 27) / oklch(0.965 0.013 20) | oklch(0.74 0.15 27) / oklch(0.27 0.06 27) |
| gov-blocked / on | oklch(0.3 0.09 27) / white | oklch(0.62 0.2 27) / oklch(0.15 0.02 27) |

In dark, the primary button inverts to near-white with dark text, and the blocked slab becomes a bright red slab with dark text, so the hard stop stays the loudest thing on screen.

## Typography

Geist for everything, Geist Mono for identifiers. Both load through `next/font/google` with `variable: "--font-sans"` and `"--font-mono"`, subsets `latin`, display `swap`.

- **Base size is 14 px** (`body`). Tables and lists use `table` (13/18); the Library's reading list sets its questions at `body` (Components › Reading list). Long answer bodies, library content and expert packets use `reading` (15/24) with a 68ch measure. **The reading face (Literata, `font-reading`) marks the words the buyer will read**: an answer body and its editor, a library entry's text, an expert's review packet, any redline, a compare card, a search snippet, an answer preview on Today, and the buyer's or answer's words quoted inside Ask. A person's own quoted words on the record (a decision rationale, a team note) take the reading face too, inside a quote bar. Everything else (labels, questions, tables, buttons, the app around the words, Ask's own prose) stays Geist. Buyer words always take the pair `font-reading text-reading`: `text-reading` is only a size, so it never marks the words on its own, and the face never switches at a viewport breakpoint or at the edit boundary (an editor keeps the face of what it edits). Literata was picked against Newsreader, Source Serif 4 and Spectral for the largest x-height at 15px (0.505em, closest to Geist's 0.527), so the two sit together without a size jump.
- **Three weights (rule 8):** 400 for content, table cells and confidence band words included; 500 for the labels of controls and a row's one title cell; 600 for titles and for a value that differs from its neighbours.
- **Page titles are 24 px** (`page-title`; an RFP's name 22, `rfp-title`). There's no larger heading on a work screen; section and card titles are `title-sm` (16, rule 15). KPI numbers use `figure` (28) and the Insights tiles `figure-lg` (30, rule 18). The Overview sets the recorded decision (or the outcome, once closed) at `figure-lg`, signed with the person's avatar, name and date: one figure-size word per page, and never a system suggestion; with none recorded the slot reads "Not yet recorded".
- **Tabular figures only where numbers align:** numeric table cells, counts, money, scores and dates in columns. Don't set `tnum` on body text: it widens Geist's and Inter's hyphens.
- **Mono** (`code`) sets requirement labels in tables ("4.01"), source locators ("row 12", "p. 77"), hashes, run ids and solicitation numbers when they stand alone. It never sets prose.
- **Case.** Sentence case for every label, button, heading and column header. No uppercase column headers, no letter-spaced small caps. Group labels in the rail are the one 11 px `label-xs` exception, still in sentence case.

## Layout

- **Shell.** A 216 px rail on `canvas` (collapsible to 52 px with `[`) holding the seven places, each with its 22 px icon tile in its identity hue, the current place a white pill with the `raised` shadow, and, under them, the person's own RFPs ("Your RFPs", at most 5, sorted by what needs them; a super admin's is "Live RFPs", the 5 live RFPs that need them most) and, while Ask is on, their last 4 Ask conversations ("Conversations", pinned first). Those two groups are links only (no counts, stages, badges or hover cards), an empty group isn't drawn, the collapsed rail shows only the places, and the one marker is the blue dot for "something here is yours to do now". While the dock would leave the page under 640 px, the rail folds to 52 px and unfolds when the dock closes (rule 5). The places and groups scroll between a pinned logo and footer. The work area is one `surface` panel inset `shell-inset` (8 px) from the window's top, right and bottom, `rounded.md`, with a 1 px `border` (D-206). Inside it, a 44 px top bar with breadcrumb (led by the place's icon tile), the ⌘K trigger and, while Ask is on, the Ask Signet button (⌘J; it wears the one-colour Signet mark, which turns full colour, its blue square lit, while something in Ask waits on the person: a turn that stopped with Needs you, or a card of theirs nobody pressed; D-228), the page, and one right dock that holds the evidence panel and, while Ask is on, the Ask panel as two tabs (tabs only when both are open). The dock is 400 px, resizable from 320 to 560, and the width persists per user. Between 1024 and 1279 px the dock overlays the page; below 1024 it is a bottom sheet.
- **Page frame (rules 1 and 17).** One title row, no intro paragraph, no banner above it. The guidance strip is a place landing page's alone and stays until the person hides it (14 days at most); an RFP's views have none and offer "How this stage works" in the RFP's More menu.
- **RFP frame (rules 2 to 4).** The two-row header (name row: name, tier, More, Export; facts line: due, owner, decision, The RFP), then the stage bar (Triage, Plan & assign, Draft, Review, Submit, Debrief; `src/lib/rfp/stages.ts`; an Overview view sits left of the stages, Activity right of them, neither with a check, dot or count), then the stage's views as underline tabs. Nothing else repeats the stage name: not a banner, not a body heading, not a button label ("Confirm checks", not "Confirm Triage checks"). One "your move" line per RFP, at the end of the views row from @4xl, its own line narrower, and invisible (its room kept) on the page it names; the views row carries no acts, a view's acts sit in its own toolbar (rule 16); the header and The RFP's trigger carry no dot or count for it. "Skip to content" lands on the stage's work region, past the header and the stage bar. A closed RFP reads as a record: the header says when it closed and how ("Closed Aug 14 · Lost") instead of counting down, no page offers a primary act or a checklist's progress, and the acts fold to one "Reopen" for super admins.
- **Views and filters (audit 6 P2, P3; rule 16).** Views that are pages are underline tabs (`SubNav`); the grey segmented track (`Segmented`, or `SubNav variant="segmented"`) only filters what's on screen, and a track that would wrap becomes a select. The Library's, Insights' and Settings' views sit in one tab row right under the top bar (`shell/section-tabs.tsx`); an RFP's views sit under its stages.
- **One time chart (D-193, amended by D-206).** One full time chart exists, the Overview's run. A count may also carry a sparkline (about 120 by 22, neutral `text-tertiary` stroke, the latest point as an ink dot, no axes) once it has a week of history; its accessible name reads the values. Neutral marks only: approved in `fill-strong`, drafted in a data gray, the plan's pace dashed tertiary, planned stages dashed, Today in `activity`. No verdict hue, no animation, and one sentence under it that says what it shows; that sentence is the chart's accessible text. At phone width the drafted line and the milestone names drop before anything scrolls.
- **Grid.** Content fills the work panel with a 28 px `gutter` (16 on a phone), and a view that runs to the panel's edges (a full-bleed table and its toolbar) pads itself to the same 28, so titles, toolbars and the first column line up on every page. A page has one of two widths (`PageFrame`): `full`, capped at `content-max`, for tables, dashboards and read-and-act pages, and `reading` (`split`, 864 px) for forms, settings and single cards; a place's tabs share one width (every Library tab is `full`, every Settings tab `reading`; People is a table, so `full`). Cards sit 16 px apart (`card-gap`) and sections 40 px apart (`section-gap`). Pages that aren't tables cap their content at 1,200 px (`content-max`). Overview runs as two columns from `@4xl` up: the decision and where it stands in the main column, your move, progress and recent activity in a 330 px side column. List-detail screens use a fixed list (320 to 400 px) and a flexible detail. Reading columns cap at 68ch, Ask's answers included. Nothing scrolls horizontally except a table that the user widened on purpose, and then only inside its own scroller.
- **Density.** Comfortable (36 px rows, 32 px controls, 12 px cell padding) is the default. Compact (28 / 28 / 8) is a per-user toggle in the rail footer and `⌘⇧D`; it changes only those three tokens. The expert packet ignores density and uses comfortable.
- **Container queries** size components (tables drop low-priority columns, cards stack) so a panel opening doesn't break the page. Viewport breakpoints only switch the shell: below 1024 px the rail becomes a sheet and the evidence panel becomes a bottom drawer. `<main>` is the page's size container, so page content uses `@xl`, `@2xl`, `@4xl` and so on (Tailwind's named sizes, never arbitrary widths). A split pane (Today's list and open act, the library's filters and table) is a container of its own, and a show/hide pair that must agree across panes queries one named container (`@container/today`, `@2xl/library:hidden`). Dialogs, sheets and popovers render in a portal with no container above them, so they keep viewport breakpoints.
- **Phone.** Only the expert packet (`/r/[review_id]`) is designed for 375 px. Other pages stay usable, not optimized.

## Elevation & Depth

Two planes (D-206). The work panel sits on the canvas; inside it, a card is one unit of work (a queue group, a decision, a properties block, a table, a chart) with a `surface-subtle` header band (title, count at the inline end), `rounded.md`, a 1 px `border` and the `raised` shadow. Rows live inside a card and are separated by `divider`; a card never sits inside a card, and a single line is never wrapped in one. The buyer's file and the Document are paper: a white sheet with a soft shadow on the `paper` canvas, under a slim toolbar (file, page, Fit, Key). Shadow exists at two levels: `raised` (1 px: cards, the selected segment, the current rail place) and `overlay` (popovers, menus, dialogs, drawers, the command palette). The evidence panel is a bordered region of the work panel, not a floating card. A workbench (a list with its detail pane, such as Requirements, Draft answers or Activity, or a plain full-width table such as Fields) is the exception to cards: its table runs full bleed across the work panel under a slim toolbar, because the table is the page and a card around it would only add an edge. Every other page puts each section in a card, `gap-card-gap` apart, with acts in the band's inline end.

## Shapes

`xs` 4 px for chips and kbd hints, `sm` 7 px for buttons, inputs, segments, tags and icon tiles, `md` 12 px for the work panel, cards and popovers, `lg` 16 px for dialogs and the command palette, `full` for state pills, avatars and Ask's Send and Stop. Ask's Send and Stop are the only round buttons, and only inside Ask's own fields: a 32 px circle inset 4 px in Today's 40 px pill and 6 px from the dock composer's corner (the field keeps its 16 px corners), ink once there are words, a quiet grey circle until then (a press still puts the person in the field), its hit area 40 px on a phone (D-275). Its arrow lifts out once on a press that starts a turn, never on Send next, and not under reduced motion. Signet's one-colour mark leads Today's pill only; the dock composer doesn't repeat it, since the panel's title wears it. A shape inside another takes the outer radius minus the padding between them, so nested corners run parallel, and never less than `xs` (4 px). Don't mix a rounded panel with a square one in the same view.

## Components

Borrowed components (shadcn, AI Elements) are copied in with their licence header and made ours before they ship: the type scale, `font-medium` only on a control's label, `focus-visible:focus-ring`, Base UI in place of Radix, and its motion onto the dur tokens, no spring.

### Governance chip (one component, every page)

Hue, icon shape and words each carry the verdict alone, so the chip reads in grayscale and for color-blind users. Render: `docs/ui/decisions/governance.png`.

| Family | Icon (Lucide) | Enum values |
|---|---|---|
| Supports | `circle-check` | citation green; number_check green; trust approved_trusted, approved_with_conditions; gate pass, exception_approved, equivalent_control_accepted |
| Unverified | `circle-dashed` (`rotate-ccw-clock` for stale) | citation amber; number_check amber; trust imported_unreviewed, review_needed, stale; extracted missing, ambiguous; gate unresolved |
| Contradicts | `circle-x` | citation red; number_check red; extracted conflicting; gate fail |
| Blocked | `octagon-x`, filled slab | d3_certification blocked; a refused always-human precondition |
| Out of circulation | `book-open`, `lock`, `arrow-right`, `archive`, `circle-slash`, `circle-minus` | trust reference_only, opportunity_specific, superseded, archived, rejected; gate not_a_gate; extracted not_applicable |

- **Suggested vs decided.** A system suggestion (gate `system_classification`, a recommendation) renders with a dashed edge and white fill plus the word "suggested". A person's decision renders solid with their name. This is how the UI makes "AI proposes, a person disposes" visible without reading, and why a dashed edge means nothing else (rule 13). The same rule covers anything an agent proposes outside a chip: Ask's proposals, plans and evidence, and an MCP agent's proposals, carry the dashed edge until a person decides, then turn solid with that person's name.
- **Roll-up** on a row shows counts in fixed order (blocked, contradicts, unverified, supports), omits zeros, and spells the counts out in its accessible name. Its blocked count is the filled slab, as the chip is (rule 12).
- Labels are words a person says: "Unreviewed", not `imported_unreviewed`; "Not in registry", not `amber`.

### Setting row

`SettingRow` (`src/components/tsi/setting-row.tsx`) is every row of a setting, on Team, Agents and System: the label (a fixed 220 px column) with one line of help under it, the control or value left-aligned beside it, taking the rest of the width, `divider` between rows, one row height. Below `@md` the value stacks under the label, left-aligned. A long value wraps in its column, never clips. A page does not draw its own label-and-value row. A page whose one section is empty or refused draws `EmptyCard` (`empty-state.tsx`): the section's band, the sentence and its act in the body.

### Workbench

`Workbench`, `WorkbenchHead`, `WorkbenchSection`, `WorkbenchPane` and `QueueRow` (`src/components/tsi/workbench.tsx`) are the one list-and-detail layout: Today, an intake item and Library › To review (Draft and Review follow). The list column (360 px, a hairline at its end) opens with the page's `PageHeader`, which names the view, then its filter, then `QueueRow`s. The detail opens with a `WorkbenchHead`: the item's title at `title-sm`, one facts line, at most one quiet act at the end. Flat sections follow, each a label at `table` 600 with a hairline above; a card appears in the detail only where the same content is a card on its own page (Library's Answer and Trust decision). A `QueueRow` has its title at 500 (600 with a dot only for a row that needs a person, rule 7), meta in secondary text, an optional leading tile and a trailing date or chip; a group that names its state (Overdue) does not repeat it on its rows. Choices in a workbench form are the flat `ChoiceList` (a ring that fills, a hover wash), never bordered cards. Below 48rem a workbench shows its list, its item, or both stacked, as the page says.

### Reading list

Library › Entries is a reading list (D-258), drawn by `ReadingList` (`src/components/library/reading-list.tsx`): its rows are answers people read, not figures they compare. It is the only one. A list whose rows carry numbers, states or acts to compare (Requirements, Facts, Owners, Library › To review) stays a table or a workbench, and another list becomes a reading list only by a decision that names it. A row is the question in full over at most two lines at `body` 500, with the source's own prefix ("TSI Canada", "ARM") before it in tertiary text ("General", on most imported titles, isn't shown); then at most two lines of the answer's first words as buyer words (`font-reading text-reading`), without a heading line that repeats the question; then one meta line in tertiary `meta` (line of business tag, topics, a cleanup flag, the owner), with Used and the last use at the inline end. In the usage sorts (Most used, Recently used) and in search the rows follow the sort, flat, and only an entry that isn't Unreviewed carries its trust chip (rule 7). In the other sorts rows group under their trust state (Approved, In review, Unreviewed, Stale, then the rest) behind a sticky heading with its count, and a row under a heading doesn't repeat its verdict. The count of what a search or filter shows stays in the toolbar. A click on the row previews it, the question is the link to the page, and the box (shown on hover, focus or once anything is picked) picks it; the pick-all box starts the toolbar. Its filters are one Filter menu (a submenu per facet, each value with its count), what's on shows as neutral chips under the toolbar, and the View menu holds the saved views: all entries, then Assigned to me, then each person's cleanup list, then (for a super admin) everyone else's views by person, each with what it matches now; its last items save the filters on now as a view and assign or archive the view that is on (D-264). In a cleanup list each row adds one reason line under the opening: the flag's name, then what the pass found. While the preview is open, and in compact density, the opening is one line. The preview leads with the answer (chip, question, words, then Copy answer and Open entry), with the entry's facts folded under "About this entry"; opened from a search, the answer marks the searched words in `selection`. The table is the same list for comparing and bulk work, one choice away in the toolbar's Show as menu (`view=table`), and the choice is kept per browser (`tsi_library_view`); a reading list has no columns to choose. Rows are a list that names each row's place in it. An entry page opened from a cleanup list names its place there too, in a bar under the title with Previous and Next (D-258 part 4). Below a tablet's width Used moves under the meta line.

### Confidence meter

Confidence is a quantity, not a verdict. Three neutral bars (filled `gray-700`), the band word and the number: "▮▮▯ Medium 0.72". Bands come from `src/lib/draft/confidence.ts`. It never uses governance hues.

### State pill

Workflow state (lifecycle, response status, expert status, job status) is a neutral pill with a dot, or a status icon that fills as work moves (empty ring, quarter, half, full, then a check) in ink beside its word. A blue dot and blue text mean the next act is the viewer's. Tier is a flat slate tag; a line of business or entity is an identity tag in its hue (Colors).

### Pending-approval marker

Policy values from `src/config/policy.ts` show the value followed by a dotted-underline "Pending approval: <approver>" with a `scale` icon. It's configuration, not evidence, so it isn't amber. In Policy's "Approver" column the column holds only who must approve; when most values are pending the norm is said once in the title's count line (the marker there is a link to the pending filter) and the rows show just the name. Only the exceptions are marked, as a quiet "Approved by <name>". The column never mixes "who must" with "who did" under one heading.

### Always-human act

Every act on the always-human list (AGENTS.md rule 12) uses one pattern: a side sheet or inline form with the evidence summary at the top, the system's recommendation labelled as such and never preselected, a rationale field labelled "Why" with one helper ("Kept on the record with your name."), the actor's avatar and name printed above the submit button ("Records as Nikki Parker"), and a primary button that names the act, all left-aligned in that order, with Skip, Cancel or a counter after the button ("Record pursue decision", never "Submit" or "OK"). After submit, the result lands as a solid, named chip and a toast with Undo where the domain allows it. Overrides of a recommendation reveal an override-reason field and keep both values on the record. One decision has one form: the trust decision, the pursue decision and the gate disposition each render through one component wherever they appear (a sheet, a queue, a bulk bar, an Ask card), and "Records as" sits in one place, above the button. `ReasonField`, `RecordsAs` and `ActFooter` in `src/components/tsi/human-act.tsx` draw it; Today's pinned `ActBar` uses the same stack. Rationale is required when an entry is promoted to trusted.

### Ask (the conversation)

Ask is the app talking, so it wears the app's shape and words; it is never a chat window beside them.

- **Signet is the agent (D-228).** The agent is called Signet, the way Linear's is called Linear: "Ask Signet" on the button and in the composer, "Signet" heading a new conversation and in the first-run note. Ask stays the verb, the feature and the dock tab. Where a line on screen has the agent as its subject ("Signet needs you before it can go on", "Signet couldn't be reached"), it says Signet, and so do the words the model reads: the manual, refusals and notes for Signet (D-232). Its face is the Signet mark, drawn by `AgentMark` (`components/ask/agent-mark.tsx`): beside the panel's title, on the button, on the working line and above the empty state. It is the brand mark, never a character, a face or a glowing orb.

- **Type.** Ask's own prose is Geist 14/20 at a 68ch measure. Words it quotes from the buyer or from an answer take the reading face. The empty-state headline is Geist at title size; Literata marks buyer words only.
- **Working line.** One line in verbs ("Reading the checklist", "Searched the library twice") led by Signet's mark, the cost so far; it folds to "Worked for 6s · read 2 pages · $0.01" with every step one click away. No spinner, no "Thinking…", no raw path or tool name. The mark's four pieces breathe apart and back in turn (1.8 s, ease-out, no spring), and that is the screen's one pulse (D-228, replacing the verb's shimmer); under reduced motion or forced colours the mark holds still.
- **Footprint.** Ask is loud only where it acted. A citation lands on the row or passage, not the page, and uses the page's own citation pill, which opens the evidence panel beside the claim. When Ask changes something, the row lands once (`surface-selected`, 180 ms) and stays. Ask never moves the page without a press: it points with a link or a highlight, and the person goes.
- **The person's seal.** When the person presses a card's act and it lands, the card presses in once (scale 0.97, 240 ms) and the decided line carries a small Signet seal that rings once in a neutral. The seal marks the person's press, never anything Signet did; a card decided elsewhere keeps the plain check, and under reduced motion nothing moves (D-228).
- **A card is the always-human act.** An act Ask may not run itself waits on a card with the same anatomy as the form on the page: the evidence it read, the sentence the preview drew, the dashed edge while it waits, a rationale when the act takes one, "Records as <name>", one button named by the act beside Dismiss. A decided card turns solid and carries the presser's name. A stale card says so in neutral text and offers "Make a fresh card"; it is never red and never still pressable.
- **Names.** Ask names an act by the button a person would press on the page ("Draft", "Assign", "Reject"), and Activity rows it wrote say "<name> via Ask". The glossary wins over the model's wording.
- **Marked conversations.** The mark means text from outside TSI (a buyer's file, a Word import, an agent's request). TSI's own section titles and question lines never set it.
- **Keys.** `⌘J` opens and closes; `⌘⇧J` toggles full size; Esc stops a running turn, and when nothing runs it closes the panel and returns focus to the opener. `⌘\` opens the evidence tab, with its empty state when nothing has been cited yet.
- **Empty state.** It sits in the middle of the panel's height, away from the composer, its words left-aligned (Connor, D-228). Signet's mark (32 px), then "Good evening, Connor" from the person's first name and the hour in the app's time zone, drawn by the client only, then the headline. When a click opens Ask the mark's pieces fly in and lock once (400 ms); a key opens it still. Three suggestions that fit the page the person is on, not an RFP page's suggestions on People. Where the page has a next act Ask can take for the person (Plan & assign's owner fill, Draft's Draft all, Q&A's buyer questions), the first suggestion is that act, counted from what the act would take now ("Assign the 83 questions with no writer by subject area"). Picking it fills the composer and nothing runs until the person sends it; it is never an always-human act. While it shows, the composer shows no ghost, so one next step is on screen.
- **Ask follows the person.** While the dock is open, moving to another page in the app keeps Ask open, its scroll and its draft; Back, Esc, ⌘J or the panel's close control closes it. The page chip follows to the new page. The URL stays the source of truth (`?ask=`, `?askv=`), so a pasted link opens the same conversation. Links that leave the app, downloads (the Word routes), `/api` paths and sign-out never carry `ask` or `askv`. Today carries one Ask field at the foot of its queue, a pill led by Signet's one-colour mark; it opens the dock and sends, and it is not drawn while the dock is open.
- **Context is a tray.** The composer shows what the next message is about: this page, plus anything pinned with "Add to Ask" or `@` from any page, kept while the person moves. Each item is a reference the server resolves for the person, never words the client vouches for: the server reads it through its page's view, as the person, with outside text marked, and an item the person can't see reads the same as one that doesn't exist. An item in the tray counts as a page read in that turn.
- **Acts say where they land.** A run line, a card and a proposal each name the RFP and page they change ("SGI RFP 26-26 · Plan & assign") with "Go to it". A row Ask changed on another page lands once when the person next opens it.
- **Something true within half a second.** The first working step is the page the person is on, read before the model runs; the step names the page's title and counts the seconds. The first sentence is a target of under three seconds, measured on live recordings by the eval runner, not guessed.
- **The new question stays in view.** A new turn pins its question near the top and the answer grows beneath it; the panel follows only while the person is at the bottom, and offers a way back to the latest when they aren't, a small button at the inline end so it never sits over a card's buttons (they start at the inline start).
- **Spend ring.** A 14 px ring sits only beside a dollar figure Ask already shows (the spend line), filling toward the person's own allowance (a viewer's too) and stopping at full. Its hover carries only what the spend line carries. The ring draws in `activity` or a neutral and keeps that hue at full; it never turns red or amber as it fills. The refusal at the allowance is the sentence, not the ring. No ring where no figure is. Refusals and failed-turn notes still carry no dollars.
- **Ghost next move.** An empty composer may show one greyed next step, drawn from the app's next-moves rules for the page, never from outside text or a model. Tab fills the ghost only while the composer is empty and the ghost is showing; otherwise Tab leaves the composer as usual. Enter never sends it, and it never moves the page. The ghost is announced to assistive tech as a suggestion, not as typed text.
- **Markers.** Thin centred rules between turns say what changed around the conversation: "Edited", a day ("Yesterday"), and "You moved to Plan & assign". Pages are named by their title, never a path.
- **Copy is what's on screen.** Copy on an answer gives its plain text and source labels, nothing the turn didn't show. Copy on a table block gives exactly the drawn block as tab-separated text: the rows shown, the headers as drawn, the footer line last; never every row, never a fresh read, never a file. A whole table leaves through the Word desk.
- **Full size is a workspace, not a page.** Conversations on the left, the answer column, the live page or an opened block as the canvas. Ask has no top-level page of its own.

### Refusals and failed notes

One shape, everywhere, Ask included: an app sentence that says what did not happen, why in the glossary's words, and who can or what to do next ("This RFP is closed, so nothing on it changes. A super admin can reopen it."). Never provider or model text, never a first-person "I can't", never an id or a number the person didn't ask for. A refused press never replaces the page: the sentence lands where the act was, and the place in a queue is kept.

### Empty states

One sentence of what's missing and one act, nothing else, left-aligned in body text (rule 14). Not-yet, no-match, refused and bad-link states share the shape. A state that ends in a sentence with nothing to press is a defect; a link that promises rows and lands on none is a worse one.

### Form fields

A field with no marker is needed. Only a field a person may leave blank carries a marker: "(optional)" after its label, in secondary text, from `Optional` or `FormField`'s `optional` prop (`src/components/tsi/form-field.tsx`). Never "(required)", and never a label that swaps its words when the need changes. Help sits under the control and is its description (`aria-describedby`).

### Buttons

Rules 9 to 11. Primary (ink), secondary (bordered), ghost. One primary and at most one secondary per region; further acts go in the region's More menu. Labels are verbs plus objects. A `kbd` hint shows only on the top bar's Search and Ask, the screen's one primary submit (⌘↵) and the shortcuts sheet; every other key is named in its control's tooltip and listed in ?. Destructive acts are secondary buttons that open a confirmation naming the consequence.

### Tables

13/18 text, one line per row with truncation and a title tooltip (the one place a native `title` is allowed; everywhere else a tooltip is the `Tooltip` component), left-aligned text and right-aligned numbers, sticky sentence-case header on `surface-subtle`, row hover `surface-hover` only on a row that opens something, selection `surface-selected` plus a 2 px blue inset on the first cell. Column visibility, sort and filters sync to the URL. Rows open a detail panel or page; they never expand inline to 300 px. The Library's Entries reading list (Workbench, Reading list) is the one list that isn't a table, and its rows run to more than one line on purpose; every other dense list of comparable rows is a table or a workbench list.

Every table renders through `src/components/ui/table.tsx`; there are no hand-built tables. The frame is a size container: each column names the container size it drops below (`hide="3xl"`), lowest priority first, so a table fits its pane at any width and nothing scrolls sideways. Priority is by meaning, not width: the name, the verdict, the next act and who can act drop last; a fixed width never squeezes the column a person scans by. The verdict drops last: Library used drops Trust before Cited by, and the trust word reads under the entry's title once its column is gone, so no width shows a row without its verdict. A table scrolls sideways only when the user widened it on purpose (AI run detail on Activity, optional columns on RFPs). `scroll="pane"` makes the frame the pane's scroller so the header stays put; `inset="page"` lines the first and last columns up with the page gutter. A cell never paints over its neighbour: the primitive clips every cell at its edge (with room for a focus ring) and breaks a word longer than the cell, so data longer than anyone planned for is cut, never overlapped. That is the floor, not the design: a column that would clip at the narrowest pane wraps, truncates on purpose with an ellipsis, or drops.

Every page is checked at the narrowest pane it gets (`tests/e2e/narrow.spec.ts`): beside Ask docked at its widest (560; rule 5 keeps the page at 640 px or wider from a 1,280 window up, 668 at 1,280 with the rail folded; the live page beside Ask at full size is 480) and on a phone, with worst-case data (long buyer names, the longest time zone names). It fails on a page that scrolls sideways, a table that scrolls sideways without being widened on purpose (`data-wide`), words that run past their box, words cut with no ellipsis, and anything lying outside its table cell. Ask docking changes the page's width without changing the window's, so page layout answers to its container (`@container` sizes), never to the viewport.

Where a row opens (D-105): a page when the row is a workspace (an RFP, an intake item, a library entry opened on purpose); the evidence panel when the detail is something to read beside the list (a preview, a source, an event, a fact); the dock under the table only when the detail holds a decision whose citations must open in the evidence panel (Requirements, Fields). Sheets carry acts, never detail.

## Motion

Motion explains a change of state and stops. Tokens: `dur-0` 90 ms (a focus ring, a press, a chip swap), `dur-1` 120 ms (hover, colour), `dur-2` 180 ms (panel open, row insert, approval landing), `dur-3` 240 ms (drawer and dialog enter), `dur-4` 400 ms (a progress fill on arrival, D-206). Easing: `ease-out` cubic-bezier(0.2, 0, 0, 1) for enter and, in new work, for exit too, at 0.75 of the enter time; no spring curves anywhere; ease-in starts slowly at the moment the person is watching, so the same duration feels slower. Uses:

- **Approval lands:** the chip crossfades from dashed to solid and the row's background pulses `surface-selected` once (180 ms).
- **AI job running:** a spinning `loader-circle` in `activity` blue with a count ("Checking claims 4 of 6"). Long jobs also show in the job tray. No shimmer or motion on content that exists; Signet's breathing mark on Ask's working line (D-228) is the only motion on a live status line, counted as the screen's one pulse.
- **Panels:** the evidence panel, the dock and sheets slide 8 px and fade; they never bounce, and a drawer never travels its own width. One thing pulses on a screen at a time: while a turn runs, Ask's working verb, and nothing else. The spinner is the job tray's and the working verb is Ask's; an Ask turn is not a tray job, so the tray does not spin for it, and neither sign appears twice on a screen.
- **Reduced motion (audit 6 P10):** fades, colour and blur keep their durations; anything that slides, scales or resizes lands at once. The spinner keeps turning, since it is the only sign of work, and progress text still updates.
- **Label morph (audit 6 P9):** a button whose label changes with state wraps it in `Morph`, so the new words blur in over `--dur-2`.
- **Opened by a key, no motion.** A surface the person opens with a shortcut (Ask on `⌘J` and `⌘⇧J`, the palette on `⌘K`) appears at once, because it's opened dozens of times a day. Opened by a click, a small popover fades in from 8 px over `dur-2`; a drawer, dialog or sheet enters over `dur-3` and leaves over `dur-2`.
- **Streamed text settles by the sentence.** Model text that streams (Ask, Draft all, edits in the Document) shows each sentence only once it's whole, fading in from a 3 px blur with the `tsi-morph` keyframes over `dur-2`. No caret, no per-token typing, so a paragraph never reflows while someone reads it. In Ask, the newest sentence takes a word cascade in place of the blur fade (Draft all and Document edits keep the blur): its words fade in 12 ms apart, capped at 240 ms, as opacity on text already laid out; earlier sentences never replay. Under reduced motion the sentence fades as one.
- **A turn lands.** A new question or answer fades in and rises 4 px over `dur-2`; under reduced motion it keeps the fade and skips the rise.
- **Progress fills (D-206).** A progress bar, the stepper's line and a sparkline draw from zero on arrival over `dur-4` (400 ms) `ease-out`, once per visit. A count that changes ticks to its new value over `dur-2`. A list's rows settle in on first load (4 px rise, 20 ms apart, capped at 200 ms). A card that opens something darkens its border on hover over `dur-1`; no lift, no scale. Under reduced motion all of them land at once, and Ask's working verb is still the screen's one pulse.

Decorative motion (Magic UI, Aceternity effects) is allowed only on empty states, the sign-in page and one "AI is working" illustration on a first-run job. Never on a table, form or review screen; the row settle and count tick above are state motion, not decoration.

## Iconography

Lucide only (already installed), 16 px in the UI, 14 px inside chips and dense rows, and 12 px only inline with meta-size text (a sort arrow, a late clock, a trailing chevron), stroke 2, `currentColor`. A glyph inside a filled 16 px step or checkbox may use stroke 3 so it reads at that size. An icon never stands alone as a meaning carrier except in the collapsed rail, where every icon has a tooltip and an accessible name. A place and a kind of work each own one icon, drawn in an icon tile (22, 26 or 30 px, `rounded.sm`, its identity hue's `-bg` with the icon in its hue) beside its words; the tile is a landmark, not a verdict. Activity rows lead with the actor's avatar or the event's icon; a properties block leads each line with a 14 px tertiary icon. One icon per concept: `circle-check` supports, `circle-dashed` unverified, `circle-x` contradicts, `octagon-x` blocked, `loader-circle` running, `panel-right` evidence, `scale` policy and decisions.

## Voice

UI copy follows VoiceDNA. Plain words, short sentences, no em dashes, contractions welcome. TSI is always "TSI". Buttons name the act ("Approve answer", "Record pursue decision"). Empty states say what's missing and offer one next act. System output says what it is: "The system suggests needs diligence", "Final decision: not yet recorded". Never "AI says no", never "unwinnable", never "seamless". Numbers carry their unit and source ("10,000+ (registry, pending Budish sign-off)"). "Bid" is the act of bidding, never the record: the record is an RFP.

- **A person never reads an id or an enum.** Every enum goes through a label table, every actor through the roster, every event through `EVENT_LABEL`, every policy key through its label. A label table comes first, every time. `replace(/_/g, " ")` is allowed only as the last line of a label function, for a value the table does not yet name, and the function lives in `src/lib/**/labels.ts` or a `label-case` helper, never inline in a component. Config keys, env var names, script paths and run ids stay in Settings › System's technical disclosure, never in a sentence.
- **One name per thing.** An act has one name, and it is the verb on its button, used the same in Ask, on cards, on Activity and in the palette. A state has one word ("Not read", not also "Not read yet" and "Not scored"). A count is computed once and shown the same everywhere it appears. The Library's review count is one selector (`libraryReviewProgress`) with fixed words: "to review" for the queue, "in review" for entries sent back, and "unreviewed", "stale", "approved" for trust states; "waiting" is never a library count.
- **Empty is blank or "None".** Never an em dash as a value.
- **Outside text is marked.** Words that came from outside TSI (a buyer file, a Word import, an agent's request, a similar bid) are wrapped and marked where a person reads them, and never sit as the app's own words beside a one-click act.
- **Plurals are right.** "1 subject area", "1 RFP"; the count and the noun come from one helper.

## Character

The product is a careful colleague who has already read everything: quiet, exact, quick to act, never theatrical. Its character shows in how the page answers back, not in decoration.

- Every reversible act gets a toast with Undo and `⌘Z`; a bulk act gets a confirmation that names the count and an Undo after.
- After a page has loaded, only the row a person or Ask just changed moves: it lands once and stays. The row settle happens on first load only.
- A button says what it will do and, after, what it did ("Record outcome" → "Recorded").
- "Show me" shows: the thing it names is lit when the page arrives.
- One blue dot means one thing waits on you, and pressing it opens that thing.
- Nothing decorative on a work screen. The sign-in page is the one allowed moment, and it should be used, quietly.

## Do's and Don'ts

- Do keep green, amber, red and the blocked slab for evidence and governance verdicts only.
- Do show the evidence for every AI output one click away, in the evidence panel.
- Do name the actor on every human act before and after it's recorded.
- Do use the primary color for one action per region.
- Don't preselect the human choice in a decision form, even when the system recommends it.
- Don't show a bare confidence number or a bare percentage without its band.
- Do use an identity hue only with its word, and only for a name or a kind.
- Don't put green or any celebratory colour on a count, a finished stage or an "all good" line; finished is ink.
- Don't let an identity hue, a card or a tint make a system output look approved; the system's read stays in its labelled well with its dashed "suggested" mark.
- Don't use 500 on running text or on a table cell other than the row's title cell.
- Don't put intro paragraphs under page titles, or a guidance strip inside an RFP.
- Don't show a count in the RFP header, or the same fact twice on one screen.
- Don't print a key on a button that isn't the screen's one primary submit.
- Don't put a card inside a card, or wrap a single line in one.
- Don't use uppercase column headers.
- Don't render a control for an act the viewer can't take, disabled or live. Hide it and, where it would be, say in one line who can ("Only writers record outcomes"). The server still refuses, but a person never meets the refusal.
- Don't let a refused press replace the page or lose the place in a queue.
- Don't let an enum, an id, a path or provider text reach a sentence a person reads.
- Don't let a state end in a sentence with nothing to press.
