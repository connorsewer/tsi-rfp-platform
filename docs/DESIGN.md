---
version: alpha
name: TSI RFX
description: Design language for the TSI RFX platform, the answer library and RFP workflow tool used by TSI's RFP team. Light theme is the default; dark values are in the Themes table.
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
  background: "{colors.gray-25}"
  surface: "{colors.gray-0}"
  surface-subtle: "{colors.gray-50}"
  surface-hover: "{colors.gray-100}"
  surface-selected: "{colors.blue-50}"
  border: "{colors.gray-200}"
  border-strong: "{colors.gray-300}"
  text: "{colors.gray-900}"
  text-secondary: "{colors.gray-600}"
  text-tertiary: "{colors.gray-500}"
  primary: "{colors.ink}"
  primary-hover: oklch(0.3 0.08 257)
  on-primary: "{colors.gray-0}"
  link: "{colors.blue-600}"
  focus: "{colors.blue-500}"
  selection: "{colors.blue-100}"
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
  figure:
    fontFamily: Geist
    fontSize: 22px
    lineHeight: 28px
    fontWeight: 600
    letterSpacing: -0.01em
    fontFeature: '"tnum"'
  figure-lg:
    fontFamily: Geist
    fontSize: 28px
    lineHeight: 34px
    fontWeight: 600
    letterSpacing: -0.015em
    fontFeature: '"tnum"'
  code:
    fontFamily: Geist Mono
    fontSize: 12px
    lineHeight: 16px
    fontWeight: 400
rounded:
  xs: 3px
  sm: 5px
  md: 7px
  lg: 10px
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
  rail: 224px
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
  evidence-panel:
    backgroundColor: "{colors.surface}"
    width: "{spacing.evidence-panel}"
  rail:
    backgroundColor: "{colors.surface-subtle}"
    width: "{spacing.rail}"
---

# TSI RFX design language

## Overview

TSI RFX is a work instrument for four people who read RFPs, check claims and sign their names to decisions all day, plus 54 SMEs who drop in to review one item. The interface is quiet so the evidence can be loud. It's dense where data is dense (the 3,520-item library, the 84-row requirement list) and calm everywhere else. Every AI output shows its evidence next to it. Every human decision is a named act with a form, an actor and a reason. The product is not a marketing surface: no gradients, glass, emoji, centered hero cards or decorative motion on work screens.

TSI's brand rules don't bind this app (Connor, 2026-09-22). Two TSI colors stay as anchors: Dark Blue as the ink of primary actions and Bright Blue as the color of focus, selection and live system activity. The TSI logo sits in the rail.

## Colors

The palette is a cool gray ramp on TSI's blue hue (257) at very low chroma, one ink, one blue, and four reserved governance hues.

- **Surfaces.** The page is `background`; content sits on `surface`. Use `surface-subtle` for the rail, table headers and secondary panels. Separate regions with a 1 px `border`, not with shadow or fill.
- **Text.** `text` for content, `text-secondary` for labels and metadata, `text-tertiary` only for hints on `surface` or `surface-subtle` (4.71:1). Never lighter.
- **Ink is the action color.** Primary buttons use `primary` (TSI Dark Blue). One primary button per region.
- **Blue has one job:** where you are and what the system is doing. It marks focus rings, selected rows, links, the "your move" dot and running AI jobs. It never fills a button.
- **Governance hues are reserved.** `gov-supports` (green), `gov-unverified` (amber), `gov-contradicts` (red) and `gov-blocked` (the dark slab) appear only on evidence and governance verdicts: claim citations, number checks, trust status, gate dispositions, conflicting extractions and rule blocks. Workflow state, schedule, confidence, tier, ownership, policy status and form errors never use them.
- **Errors in forms** use `gov-contradicts` text with an icon and a message, because a failed submit is the system disagreeing with the input. It's the only non-verdict use, and it always carries words.

Contrast is checked by `docs/ui/check-contrast.py`: every text pair passes 4.5:1 in both themes, focus passes 3:1, and every color sits inside sRGB.

## Themes

Light is the default. Dark is built under `:root[data-theme="dark"]` in `src/app/globals.css`, with dark values for every token a component can reach (primitives, shadows, chart and data colors, diffs, governance, focus, selection). The theme menu in the rail footer offers System, Light and Dark and saves the choice per browser; an inline script in the root layout sets `data-theme` before first paint and follows `prefers-color-scheme` while the choice is System.

| Token | Light | Dark |
|---|---|---|
| background | oklch(0.988 0.002 257) | oklch(0.17 0.012 257) |
| surface | oklch(1 0 0) | oklch(0.2 0.014 257) |
| surface-subtle | oklch(0.975 0.003 257) | oklch(0.225 0.014 257) |
| surface-hover | oklch(0.955 0.004 257) | oklch(0.25 0.016 257) |
| surface-selected | oklch(0.97 0.013 256) | oklch(0.29 0.05 258) |
| border | oklch(0.925 0.006 257) | oklch(0.3 0.016 257) |
| border-strong | oklch(0.87 0.008 257) | oklch(0.37 0.018 257) |
| text | oklch(0.21 0.04 257) | oklch(0.95 0.005 257) |
| text-secondary | oklch(0.47 0.018 257) | oklch(0.75 0.012 257) |
| text-tertiary | oklch(0.54 0.015 257) | oklch(0.64 0.014 257) |
| primary | oklch(0.235 0.075 257) | oklch(0.93 0.01 257) |
| on-primary | oklch(1 0 0) | oklch(0.2 0.03 257) |
| link, activity | oklch(0.55 0.19 258) | oklch(0.74 0.13 255) |
| focus | oklch(0.66 0.165 256) | oklch(0.7 0.15 256) |
| gov-supports / bg | oklch(0.5 0.13 150) / oklch(0.965 0.035 150) | oklch(0.78 0.14 150) / oklch(0.27 0.05 150) |
| gov-unverified / bg | oklch(0.53 0.12 65) / oklch(0.97 0.03 85) | oklch(0.82 0.13 80) / oklch(0.28 0.05 75) |
| gov-contradicts / bg | oklch(0.52 0.19 27) / oklch(0.965 0.013 20) | oklch(0.74 0.15 27) / oklch(0.27 0.06 27) |
| gov-blocked / on | oklch(0.3 0.09 27) / white | oklch(0.62 0.2 27) / oklch(0.15 0.02 27) |

In dark, the primary button inverts to near-white with dark text, and the blocked slab becomes a bright red slab with dark text, so the hard stop stays the loudest thing on screen.

## Typography

Geist for everything, Geist Mono for identifiers. Both load through `next/font/google` with `variable: "--font-sans"` and `"--font-mono"`, subsets `latin`, display `swap`.

- **Base size is 14 px** (`body`). Tables and lists use `table` (13/18). Long answer bodies, library content and SME packets use `reading` (15/24) with a 68ch measure. **The reading face (Literata, `font-reading`) marks the words the buyer will read**: an answer body and its editor, a library entry's text, an expert's review packet and any redline, Ask's included. Everything else (labels, questions, tables, buttons, the app around the words) stays Geist. Literata was picked against Newsreader, Source Serif 4 and Spectral for the largest x-height at 15px (0.505em, closest to Geist's 0.527), so the two sit together without a size jump.
- **Two weights on a screen:** 400 for content, 600 for titles and the one emphasized value in a row. 500 is allowed for button and tab labels only. The current app's 500-everywhere body goes away.
- **Page titles are 18 px.** There's no larger heading on a work screen. KPI numbers use `figure` (22) and, on the library health strip only, `figure-lg` (28).
- **Tabular figures only where numbers align:** numeric table cells, counts, money, scores and dates in columns. Don't set `tnum` on body text: it widens Geist's and Inter's hyphens.
- **Mono** (`code`) sets requirement labels in tables ("4.01"), source locators ("row 12", "p. 77"), hashes, run ids and solicitation numbers when they stand alone. It never sets prose.
- **Case.** Sentence case for every label, button, heading and column header. No uppercase column headers, no letter-spaced small caps. Group labels in the rail are the one 11 px `label-xs` exception, still in sentence case.

## Layout

- **Shell.** A 224 px light rail (collapsible to 52 px with `[`), a 44 px top bar with breadcrumb, the ⌘K trigger and, while Ask is on, the Ask button (⌘J; it carries the blue dot while something in Ask waits on the person: a turn that stopped with Needs you, or a card of theirs nobody pressed), the page, and an optional 400 px evidence panel on the right that the user can resize from 320 to 560 px. Panel width persists per user.
- **Page frame.** Every page starts with one title row: an 18 px title, one line of secondary facts, and actions on the right. No intro paragraphs; explanations move to empty states, tooltips and the help line under a form.
- **RFP frame.** One header block (name, state, deadline with timezone and countdown, owner, decision, tier, spend), then the stage bar (Triage, Plan & assign, Draft, Review, Submit, Debrief; `src/components/rfp/stages.ts`), then the stage's views as underline tabs. Nothing else repeats the stage name.
- **Views and filters (audit 6 P2, P3).** Views that are pages are underline tabs (`SubNav`); the grey segmented track (`Segmented`, or `SubNav variant="segmented"`) only filters what's on screen. The Library's, Insights' and Settings' views sit in one tab row right under the top bar (`shell/section-tabs.tsx`); an RFP's views sit under its stages.
- **Grid.** Content fills the width between rail and panel with 24 px side padding. List-detail screens use a fixed list (320 to 400 px) and a flexible detail. Reading columns cap at 68ch. Nothing scrolls horizontally except a table that the user widened on purpose, and then only inside its own scroller.
- **Density.** Comfortable (36 px rows, 32 px controls, 12 px cell padding) is the default. Compact (28 / 28 / 8) is a per-user toggle in the rail footer and `⌘⇧D`; it changes only those three tokens. The SME packet ignores density and uses comfortable.
- **Container queries** size components (tables drop low-priority columns, cards stack) so a panel opening doesn't break the page. Viewport breakpoints only switch the shell: below 1024 px the rail becomes a sheet and the evidence panel becomes a bottom drawer. `<main>` is the page's size container, so page content uses `@xl`, `@2xl`, `@4xl` and so on (Tailwind's named sizes, never arbitrary widths). A split pane (Today's list and open act, the library's filters and table) is a container of its own, and a show/hide pair that must agree across panes queries one named container (`@container/today`, `@2xl/library:hidden`). Dialogs, sheets and popovers render in a portal with no container above them, so they keep viewport breakpoints.
- **Phone.** Only the SME packet (`/r/[review_id]`) is designed for 375 px. Other pages stay usable, not optimized.

## Elevation & Depth

Flat by default. Borders separate; fills group. Shadow exists at two levels only: `raised` (1 px, for the selected segment and the active rail item) and `overlay` (popovers, menus, dialogs, drawers, the command palette). Cards never cast shadows on a work screen. The evidence panel is a bordered region, not a floating card.

## Shapes

Radii stay small because the product is rectangular data: `xs` 3 px for chips and kbd hints, `sm` 5 px for buttons, inputs and segments, `md` 7 px for panels and popovers, `lg` 10 px for dialogs and the command palette, `full` for state pills and avatars. Don't mix a rounded panel with a square one in the same view.

## Components

### Governance chip (one component, every page)

Hue, icon shape and words each carry the verdict alone, so the chip reads in grayscale and for color-blind users. Render: `docs/ui/decisions/governance.png`.

| Family | Icon (Lucide) | Enum values |
|---|---|---|
| Supports | `circle-check` | citation green; number_check green; trust approved_trusted, approved_with_conditions; gate pass, exception_approved, equivalent_control_accepted |
| Unverified | `circle-dashed` (`rotate-ccw-clock` for stale) | citation amber; number_check amber; trust imported_unreviewed, review_needed, stale; extracted missing, ambiguous; gate unresolved |
| Contradicts | `circle-x` | citation red; number_check red; extracted conflicting; gate fail |
| Blocked | `octagon-x`, filled slab | d3_certification blocked; a refused always-human precondition |
| Out of circulation | `book-open`, `lock`, `arrow-right`, `archive`, `circle-slash`, `circle-minus` | trust reference_only, opportunity_specific, superseded, archived, rejected; gate not_a_gate; extracted not_applicable |

- **Suggested vs decided.** A system suggestion (gate `system_classification`, a recommendation) renders with a dashed edge and white fill plus the word "suggested". A person's decision renders solid with their name. This is how the UI makes "AI proposes, a person disposes" visible without reading. The same rule covers anything an agent proposes outside a chip: Ask's proposals, plans and evidence, and an MCP agent's proposals, carry the dashed edge until a person decides, then turn solid with that person's name.
- **Roll-up** on a row shows counts in fixed order (blocked, contradicts, unverified, supports), omits zeros, and spells the counts out in its accessible name.
- Labels are words a person says: "Unreviewed", not `imported_unreviewed`; "Not in registry", not `amber`.

### Confidence meter

Confidence is a quantity, not a verdict. Three neutral bars (filled `gray-700`), the band word and the number: "▮▮▯ Medium 0.72". Bands come from `src/lib/draft/confidence.ts`. It never uses governance hues.

### State pill

Workflow state (lifecycle, response status, SME status, job status) is a neutral pill with a dot. A blue dot and blue text mean the next act is the viewer's. Tier and LOB are flat tags.

### Pending-approval marker

Policy values from `src/config/policy.ts` show the value followed by a dotted-underline "Pending approval: <approver>" with a `scale` icon. It's configuration, not evidence, so it isn't amber.

### Always-human act

Every act on the always-human list (AGENTS.md rule 12) uses one pattern: a side sheet or inline form with the evidence summary at the top, the system's recommendation labelled as such and never preselected, a required rationale field, the actor's name printed above the submit button ("Records as Nikki Parker"), and a primary button that names the act ("Record pursue decision", never "Submit" or "OK"). After submit, the result lands as a solid, named chip and a toast with Undo where the domain allows it. Overrides of a recommendation reveal an override-reason field and keep both values on the record.

### Form fields

A field with no marker is needed. Only a field a person may leave blank carries a marker: "(optional)" after its label, in secondary text, from `Optional` or `FormField`'s `optional` prop (`src/components/tsi/form-field.tsx`). Never "(required)", and never a label that swaps its words when the need changes. Help sits under the control and is its description (`aria-describedby`).

### Buttons

Primary (ink), secondary (bordered), ghost. One primary per region. Labels are verbs plus objects. A button whose act has a shortcut shows the key in a `kbd` hint. Destructive acts are secondary buttons that open a confirmation naming the consequence.

### Tables

13/18 text, one line per row with truncation and a title tooltip, left-aligned text and right-aligned numbers, sticky sentence-case header on `surface-subtle`, row hover `surface-hover` only on a row that opens something, selection `surface-selected` plus a 2 px blue inset on the first cell. Column visibility, sort and filters sync to the URL. Rows open a detail panel or page; they never expand inline to 300 px.

Every table renders through `src/components/ui/table.tsx`; there are no hand-built tables. The frame is a size container: each column names the container size it drops below (`hide="3xl"`), lowest priority first, so a table fits its pane at any width and nothing scrolls sideways. A table scrolls sideways only when the user widened it on purpose (AI run detail on Activity, optional columns on RFPs). `scroll="pane"` makes the frame the pane's scroller so the header stays put; `inset="page"` lines the first and last columns up with the page gutter.

Where a row opens (D-105): a page when the row is a workspace (an RFP, an intake item, a library entry opened on purpose); the evidence panel when the detail is something to read beside the list (a preview, a source, an event, a fact); the dock under the table only when the detail holds a decision whose citations must open in the evidence panel (Requirements, Fields). Sheets carry acts, never detail.

## Motion

Motion explains a change of state and stops. Tokens: `dur-1` 120 ms (hover, press, chip swap), `dur-2` 180 ms (panel open, row insert, approval landing), `dur-3` 240 ms (drawer and dialog enter). Easing: `ease-out` cubic-bezier(0.2, 0, 0, 1) for enter and, in new work, for exit too, at 0.75 of the enter time; ease-in starts slowly at the moment the person is watching, so the same duration feels slower. Existing `ease-in` cubic-bezier(0.4, 0, 1, 1) exits move over as their components are touched. Uses:

- **Approval lands:** the chip crossfades from dashed to solid and the row's background pulses `surface-selected` once (180 ms).
- **AI job running:** a spinning `loader-circle` in `activity` blue with a count ("Checking claims 4 of 6"). Long jobs also show in the job tray. No shimmer on content that exists.
- **Panels:** the evidence panel and sheets slide 8 px and fade; they never bounce.
- **Reduced motion (audit 6 P10):** fades, colour and blur keep their durations; anything that slides, scales or resizes lands at once. The spinner keeps turning, since it is the only sign of work, and progress text still updates.
- **Label morph (audit 6 P9):** a button whose label changes with state wraps it in `Morph`, so the new words blur in over `--dur-2`.
- **Opened by a key, no motion.** A surface the person opens with a shortcut (Ask on `⌘J` and `⌘⇧J`, the palette on `⌘K`) appears at once, because it's opened dozens of times a day. Opened by a click, it fades in from 8 px over `dur-2`.
- **Streamed text settles by the sentence.** Model text that streams (Ask, Draft all, edits in the Document) shows each sentence only once it's whole, fading in from a 3 px blur with the `tsi-morph` keyframes over `dur-2`. No caret, no per-token typing, so a paragraph never reflows while someone reads it.

Decorative motion (Magic UI, Aceternity effects) is allowed only on empty states, the sign-in page and one "AI is working" illustration on a first-run job. Never on a table, form or review screen.

## Iconography

Lucide only (already installed), 16 px in the UI, 14 px inside chips and dense rows, and 12 px only inline with meta-size text (a sort arrow, a late clock, a trailing chevron), stroke 2, `currentColor`. A glyph inside a filled 16 px step or checkbox may use stroke 3 so it reads at that size. An icon never stands alone as a meaning carrier except in the collapsed rail, where every icon has a tooltip and an accessible name. One icon per concept: `circle-check` supports, `circle-dashed` unverified, `circle-x` contradicts, `octagon-x` blocked, `loader-circle` running, `panel-right` evidence, `scale` policy and decisions.

## Voice

UI copy follows VoiceDNA. Plain words, short sentences, no em dashes, contractions welcome. TSI is always "TSI". Buttons name the act ("Approve answer", "Record pursue decision"). Empty states say what's missing and offer one next act. System output says what it is: "The system suggests needs diligence", "Final decision: not yet recorded". Never "AI says no", never "unwinnable", never "seamless". Numbers carry their unit and source ("10,000+ (registry, pending Budish sign-off)").

## Do's and Don'ts

- Do keep green, amber, red and the blocked slab for evidence and governance verdicts only.
- Do show the evidence for every AI output one click away, in the evidence panel.
- Do name the actor on every human act before and after it's recorded.
- Do use the primary color for one action per region.
- Don't preselect the human choice in a decision form, even when the system recommends it.
- Don't show a bare confidence number or a bare percentage without its band.
- Don't use more than two font weights on a screen, except 500 on button and tab labels.
- Don't put intro paragraphs under page titles.
- Don't wrap every section in a card.
- Don't use uppercase column headers.
- Don't render disabled buttons for acts a viewer can't take; show who can take them.
