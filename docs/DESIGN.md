---
version: 3
name: Signet
description: Design language for Signet, the answer library and RFP workflow tool used by TSI's RFP team. The bar, the principles and twelve rules. Values are in docs/ui/foundations.md; how each part is drawn is in docs/ui/patterns/.
decided: D-295 (2026-10-24). Frozen until 2026-11-23.
---

# Signet design language

This file is the bar and the rules. It is short on purpose. How each part is drawn lives in `docs/ui/patterns/` (one file per pattern), token values in `docs/ui/foundations.md`, what each page is for in `docs/ui/pages/charters.md`, and why a choice was made in `docs/DECISIONS.md`. When those disagree with this file, this file wins and the other one is fixed in the same PR.

Version 3 replaces the twenty screen rules of D-198 and D-206 (D-295). Every v2 sentence survives, word for word, in a pattern file or in foundations; section 7 maps the old sections and rule numbers to the new ones, and section 8 lists what the app does not meet yet and which PR brings it there.

## 1. North star

Signet is the instrument a senior bid manager would pick over Word, Outlook and a spreadsheet: fast, exact, and quietly beautiful. A person who opens it should know in three seconds what needs them, trust every claim on the screen, and feel the care in how it moves.

It is a work instrument for the few people who read RFPs, check claims and sign their names to decisions all day, plus the experts who drop in to review one item. Every AI output shows its evidence next to it. Every human decision is a named act with a form, an actor and a reason. It is not a marketing surface: no gradients, glass, emoji or ornament on work screens.

The bench we measure against, and what we take from each:

| Bench | What we take |
|---|---|
| Linear | Speed, calm surfaces, status you read without reading, keyboard first, a phone app that is a real app |
| Stripe Dashboard | Numbers you trust: every figure with its unit, source and time |
| Attio | Records where colour means something and tables feel like tools |
| Things, Craft | Moments that feel earned, motion that explains |
| Grammarly, Writer | Suggestions that sit beside the words and wait for a person |

## 2. Principles, in the order they win

When two principles pull apart, the higher one wins.

1. **Truth first.** Evidence, verdicts and who decided are never ambiguous. A system suggestion never looks decided. Nothing on the screen looks approved unless a named person approved it.
2. **The next move is obvious.** Every screen has one lead: the thing that needs this person now. A person who squints at a screenshot can point to it.
3. **Calm by default, loud on purpose.** Surfaces stay quiet so the few loud things are heard: late, blocked, contradicted, yours. Loudness is a budget: besides the one primary act, each screen spends it on at most two marks, and when more compete, blocked and contradicted win over late, and late over yours.
4. **Dense where people compare, generous where they read.** Tables and queues pack; answers, the Document and the expert page breathe.
5. **Works in a hand.** Every page works on a phone through the shared phone parts: the header that hands its title to the top bar, Find then one sideways chip row, phone rows in place of tables, and bottom sheets (D-285 to D-287). Five pages are designed at 390 px first and widened: Today, Ask, approvals, the expert page and an RFP's Overview. The menu and Ask stay in the top bar; there is no bottom tab bar (D-293).
6. **Craft is visible; celebration is earned.** Every transition is considered. A celebration happens only on a real milestone, once.

## 3. The quality bar

A UI pull request is ready when every answer is yes, shown with whole-page shots at 1,280 and 400, light and dark (`scripts/design-shots.ts --pages`), beside the canonical screen it is closest to (`docs/ui/canonical/`, from PR 4; until then the page's charter).

1. **Squint.** Blurred to 8 px, the lead is still the strongest shape on the screen.
2. **Three seconds.** A person new to the page can say what it is for and what to press.
3. **One lead, two supports.** At most one primary act, at most two loud marks besides it (principle 3), everything else quiet.
4. **Every state drawn.** Empty, loading, partial, error, refused, very long names, 400 rows, a closed RFP, a viewer.
5. **Rhythm.** Spacing comes from the scale; nothing is placed by eye; edges line up across sections.
6. **Both themes, both hands.** Dark is designed, not inverted. The phone layout is a layout, not the desktop stacked.
7. **Motion explains.** Every change of state a person might miss has a transition; nothing moves for its own sake; reduced motion is respected.
8. **Words.** The glossary's words, one name per thing, no id or enum, no em dash (`patterns/words.md`).
9. **Better than the bench.** The reviewer names the bench screen (section 1) and says where this one is as good or better. "Compliant" is not the bar.

A Design review still ends with "Page fit: holds / strains / breaks" against the charter (`docs/WORKFLOW.md`).

## 4. The rules

Twelve. A new rule retires or merges an old one; the count does not grow. Each rule names the pattern file where its detail lives.

1. **Colour carries meaning, in four reserved families, and never alone.**
   - **Verdict** (green, amber, red, the blocked slab): evidence and governance verdicts only, and form errors through `FormError`. Each verdict reads in grayscale by its icon and word.
   - **Attention** (time): not a hue (D-288). Risk of another kind (a blocked claim, a contradicted figure) stays a verdict. Due soon is an ink outline with a clock; late is a filled ink chip with a clock and the time in words ("Late 2 days"); late and yours is the filled blue chip. A warm hue was tested and rejected: under deuteranopia an orange sits 4 units from the verdict red, so "late" and "contradicts" would read as one mark.
   - **You** (blue): what is yours, now: your move, selection, focus, links, running work. It never fills a button.
   - **Identity** (violet, teal, orchid, cyan, slate): names and kinds, always with the word.

   Everything else is ink and gray. Status (where work is) is a glyph that fills, in ink. → `patterns/colour.md`, `patterns/governance-chip.md`
2. **A suggestion is dashed until a person decides**; then it is solid and carries their name. A dashed edge means nothing else. This holds for anything an agent proposes, in Ask or over the agent endpoint. → `patterns/governance-chip.md`
3. **One lead per screen.** The lead is the answer to "what needs me here?". It gets the screen's largest type after the title (the `lead` role), its strongest placement (the top of the main column, or the top of the phone screen) and the one primary act. A recorded decision is history: a signed line, not the hero. On an RFP, "your move" is a blue chip in the name row that links to the page owning the act, hidden on that page, and never an ink button, so each view keeps one primary (D-289). Hierarchy comes from size, weight and placement before it comes from boxes. → `patterns/page-frame.md`
4. **Containers by role.** A section is bare by default: a heading, then content, sections separated by space. A **well** holds the system's read and properties. A **card** is one object a person acts on as a unit (a decision, a queue group, a chart). A **sheet** is paper (the buyer's file, the Document). No card in a card; no card around a single line. A workbench's table runs full bleed. → `patterns/containers.md`
5. **Say the norm once, mark the exceptions.** A column says its usual value in the count line and marks only the rows that differ, for kinds, states, sources and verdicts alike. A facet with one value is not drawn. → `patterns/tables.md`
6. **One fact, one place, except at the point of decision.** A fact lives once per screen; it may repeat only where a person makes a decision that needs it in view, and then adds who, when or what changed. The RFP header owns the deadline, which it states as relative time; the exact time in both zones is one hover away (D-290). → `patterns/page-frame.md`
7. **Acts are named and never disabled.** One primary and at most one secondary per region; the rest in its More menu. Labels are verbs plus objects, one name per act. A press too early says what is missing beside the button and focuses the field. An act the viewer can't take is not drawn; one line says who can. A key hint shows only on the top bar's Search and Ask, the screen's one primary submit (⌘↵) and the shortcuts sheet. → `patterns/buttons.md`
8. **Always-human acts share one anatomy**: the evidence, the system's read labelled and never preselected, Why, "Records as", and a button named by the act. One decision has one form wherever it appears, Ask's cards included. → `patterns/human-act.md`
9. **Buyer words wear the reading face**; the app around them does not. Literata marks what the buyer will read and a person's own words on the record; everything else is Geist. The Library stays a reading list (D-258, kept by D-291). → `patterns/type.md`, `patterns/reading-list.md`
10. **Every state is designed.** Empty states are one sentence and one act, left-aligned, from one component. Refusals say what didn't happen, why, and who can, where the act was, never replacing the page. A sentence that explains the app appears once, where the act is. → `patterns/states.md`
11. **It fits its pane.** Components answer to their container, never the window. Every page is checked at 390, beside Ask at 560 and at 1,280; nothing scrolls sideways that a person didn't widen. Every pressable control has a 24 px hit area, 44 px on a phone and on the expert page. → `patterns/layout.md`
12. **Motion explains; celebration is earned.** State changes move (up to 240 ms; a progress fill on arrival 400 ms; ease-out, no spring); one thing pulses on a screen at a time. A milestone (RFP submitted, won, the last gate cleared before submission) gets one moment, up to 600 ms, never on a routine act, never twice. → `patterns/motion.md`

## 5. Foundations, in words

Numbers are in `docs/ui/foundations.md`. This section says what each scale is for.

- **Colour.** A cool gray ramp on TSI's blue (hue 257), one ink (TSI Dark Blue, the primary act), one blue (TSI Bright Blue: you and now), and the four families of rule 1. Contrast is checked in both themes by `docs/ui/check-contrast.py`: WCAG 2 (4.5:1 for text, 3:1 for marks) and, from PR 2, APCA at the target each type role sets, because dark grays can pass WCAG 2 and still read faint. Each family is also checked for colour-blind separation against its neighbours.
- **Type.** Roles, not pixel sizes (D-292): `lead` (one per screen), page title, `rfp-title`, section, body, table, meta, label, reading (buyer words), mono (identifiers), figure (KPI numbers). The sizes and steps belong to foundations. Three weights: regular for content, medium for control labels and a row's one title cell, semibold for titles and a value that differs from its neighbours. Weight never marks a sentence.
- **Space.** A 4 px grid and four steps by role: inside a part, between related things, between sections, and the page gutter. Space separates sections before a line or a box does.
- **Elevation.** Flat (the page), raised (a card), floating (menus, popovers), modal (dialogs, the palette). One shadow per level per theme.
- **Shape.** Corners by size, and nested corners run parallel. Round buttons only for Ask's Send and Stop.
- **Data.** Numbers carry their unit and source. One chart for a trend or a split, never for decoration; verdict hues appear in a chart only when it charts verdicts. A chart palette of its own is later work (`patterns/charts.md`).
- **Brand.** The Signet mark's grid (two quarter-circles and two squares on a 2×2) is the one motif: the rail, Ask's face, empty-state marks, the milestone seal, the sign-in page. The TSI logo stays on the proposals Signet builds for buyers. No other decoration.

## 6. Where the rest lives

| What | Where |
|---|---|
| Token values, both themes, shapes, icons | `docs/ui/foundations.md` (kept by hand until PR 2 generates it from `globals.css`) |
| How a part is drawn | `docs/ui/patterns/<name>.md` |
| What a page is for, its lead, its budget | `docs/ui/pages/charters.md`; canonical shots in `docs/ui/canonical/` from PR 4 |
| Which page owns each fact and act | `docs/ui/pages/app-map.md` |
| A ruling on one screen (which state carries the primary, a cookie, a file path) | the PR and `docs/DECISIONS.md`, never this file |
| Ask's conversation design | `docs/ui/patterns/ask.md` |
| Keyboard and feedback | `docs/ui/interaction.md` |
| Voice | VoiceDNA, `docs/GLOSSARY.md`, and the short list in `patterns/words.md` |

## 7. From v2 to v3

Code comments and older decisions cite v2's sections and rule numbers: a "(rule N)" in code or in a decision before D-295 means the v2 number. This is where each went.

| v2 rule | v3 rule | Detail now in |
|---|---|---|
| 1 Page frame | 3 | `page-frame.md` |
| 2 RFP header | 3, 6 | `page-frame.md` |
| 3 Your move | 3 | `page-frame.md` |
| 4 Stage bar | 11 | `page-frame.md` |
| 5 Shell beside Ask | 11 | `layout.md` |
| 6 One fact, one place | 6 | `page-frame.md` |
| 7 Norms and exceptions | 5 | `tables.md` |
| 8 Weight | foundations, Type | `type.md` |
| 9 Submit and confirm buttons | 7 | `buttons.md` |
| 10 Buttons | 7 | `buttons.md` |
| 11 Keyboard hints | 7 | `buttons.md` |
| 12 Governance hues | 1 | `colour.md` |
| 13 Dashed edge | 2 | `governance-chip.md` |
| 14 Empty states and empty frames | 10 | `states.md` |
| 15 Headings | 3 | `page-frame.md` |
| 16 Views and filters | 5, 11 | `tables.md` |
| 17 Explanations | 10 | `states.md` |
| 18 Figures | 3 | `page-frame.md` |
| 19 Narrow panes | 11 | `layout.md` |
| 20 Hit areas | 11 | `layout.md` |

| v2 section | Now in |
|---|---|
| Front matter tokens, Themes, Shapes, Iconography, borrowed components | `docs/ui/foundations.md` |
| Overview | sections 1 and 5 here; the mark and the rail in `page-frame.md` |
| Colors, Confidence meter, State pill | `colour.md` |
| Typography | `type.md` |
| Layout: shell, page frame, RFP frame, grid | `page-frame.md` |
| Layout: views and filters | `tables.md` |
| Layout: one time chart | `charts.md` |
| Layout: density, container queries, phone | `layout.md` |
| Elevation & Depth, Workbench, Setting row | `containers.md` |
| Governance chip | `governance-chip.md` |
| Reading list | `reading-list.md` |
| Pending-approval marker, Tables | `tables.md` |
| Always-human act | `human-act.md` |
| Ask (the conversation) | `ask.md` |
| Refusals, Empty states, Character | `states.md` |
| Form fields, Buttons | `buttons.md` |
| Motion | `motion.md` |
| Voice | `words.md` |
| Do's and Don'ts | `checklist.md` |

## 8. What the app doesn't meet yet

These rules are decided and the app is moving to them, one PR at a time, in the order of the unified UI plan. Until a PR lands, the screen it names follows its pattern file as written, and a review does not count the gap as a finding.

| Rule | Gap today | Lands in |
|---|---|---|
| 1 Attention family, status glyphs | Late is grey text; no shared chip or glyph set | PR 3 (the RFP frame), then each page |
| 3 "Your move" chip, one lead | A line at the end of the views row; Overview leads with the recorded decision | PR 3, PR 4 |
| 4 Bare sections | Every page outside a workbench puts each section in a card | PR 4 (Overview), then page by page |
| 5 Norm once for every column | Only verdict columns say their norm | PR 7 |
| 6 Relative deadline in the header | The facts line prints both clocks | PR 3 |
| 11 Header hand-off at every width | Phones only (#772) | PR 3 (D-294) |
| Foundations: type roles, APCA, generated tokens | The v2 ladder; WCAG 2 only; tokens copied by hand | PR 2, PR 5, PR 6 |
| 12 Milestone moment | A toast | Later |

## 9. Changing this file

Frozen until 23 November 2026 (D-295): no rule is added, merged or reworded, and a thread that needs one asks the coordinator, who brings it to Connor. Pattern files, foundations and charters keep changing with the app. After the freeze a new rule retires or merges one, sections 1 to 6 stay under 2,500 words (sections 7 and 8 go once the plan has landed), a rule that only one screen needs is a ruling, and each quarter the design thread reads this file against the shipped app and deletes what the app no longer needs.
