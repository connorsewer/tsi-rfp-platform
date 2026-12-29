# Overview

`/rfps/[id]/overview` · D-193 · New

## Job
Tell someone walking in cold what needs them on this RFP, how far along it is and what stands on the record. Canonical screen one (unified plan PR 4): the screen the other pages are reviewed against for DESIGN.md rules 3 and 4.

## Users and the act it leads to
Anyone on the RFP; leadership and Connor read it cold. The one act is the person's move, the act's own page one press away. Every count, finding and fact links to the page that owns it.

## Layout
`PageFrame width="full"`, two columns from `@4xl` (the 330 px side column at the end), the lead unboxed at the top of the main column, then every section in a card, `card-gap` apart (rule 4, D-299). Below `@4xl` it stacks: the lead, the main column, then the side column. Designed at 390 first. No page title: the RFP header is the title row. Each section is drawn only when it has something to say, and they settle in 30 ms apart (none under reduced motion).

```
+-------------------------------------------------+------------------------------+
| • Your next step                                | [On the record] Issuer, the  |
| Did this go out?                (lead, 24/30)   |  buyer's scope sentence      |
| Overdue · deadline was Oct 22                   |  Due      Oct 22, 2:00 PM ...|
| [Open Submit]                (the one primary)  |  Decision Pursue             |
| 2 more of yours on this RFP · Today             |           (NP) Recorded by...|
|                                                 |  Deal owner, value, term,    |
| [Where it stands]                               |  Submit by, AI spend         |
| [==ink bar: approved, drafted, the rest======]  |  System · Risk high · Open   |
| 1 / 83     1 / 84     0 / 33     1             |  Decision                    |
| Answers    Mandatory  Gates      Expert q.      |                              |
| [How far along]                                 | [Recent activity] All activ. |
| [What the system noticed]                       |  (NP) Bid decision recorded  |
+-------------------------------------------------+------------------------------+
```

## Sections
1. **The lead** (rule 3). The person's move at the `lead` role (24/30, 21/27 on a phone), the largest type on the page, a step above the RFP's 22 px name: the blue "Your next step" label, the act's title, when and what, the act's own ink button ("Open <stage>", full width and 44 px on a phone) and "N more of yours on this RFP · Today". The person's move is the same act the header's Your next step chip names on the RFP's other pages, also from drafting to the send, so one RFP never shows two next steps (D-618). With no move of theirs, open work's next line leads (from drafting to the send), else the RFP's next open act, quiet, with a link; waiting on others, that line; closed, the outcome, signed. The header's Your next step chip is not drawn here (D-289). The lead is the one part of the page with no card (D-299).
2. **Where it stands** ("Where it ended" once closed). One ink bar for the answers (approved, drafted, the rest; said in words for assistive tech), then the counts at `figure-sm` (22/28), a step under the lead: answers approved, mandatory met, gates decided, expert questions; closed, days from intake to submit. Each is one link named in words. On a phone each count is a row, its figure at the end. While the run has nothing to draw, its sentence closes this section.
3. **How far along** ("How it ran" once closed). The one time chart, a card. Held, its sentence closes Where it stands; with no counts either, it is plain text under the lead (no card around a single line).
4. **What the system noticed.** Labeled System. At most three stored findings, rows between hairlines, each with "Open" and, while Ask is on, "Ask about this". None: not drawn.
5. **On the record** (side column, a card). The issuer and the buyer's scope sentence in `OutsideWords`; then Due on both clocks, the decision as a signed row (the word, then who and when beside their avatar: history, not the lead), the deal owner, the value, term, the buyer's dates, how to submit and AI spend (a quiet property; in full on Activity). The rows are `onRecord`, the same The RFP drawer shows. Under them the system's read is one line: the suggestion while nobody has decided, the risk, "Changed since the package", "Open Decision".
6. **Recent activity.** Milestones only, newest first, each signed, then "All activity".

## Reads
`rfpOverview` (`src/lib/rfp/overview.ts`): stored records only, no model call. Ask reads the same through `views/overview.ts`, the buyer's words and the system's reads marked.

## Ask
- Empty state on this page (`overviewMoves`): "Brief me in three sentences"; "Why did we decide <decision>?" (before a decision "What would change the recommendation?", won "What won it for us?", lost "What cost us the award?"); "What could stop us submitting on time?" (closed: "What should we reuse next time?").
- Pressing Full size where it has a canvas (R9 "three"), on a person's conversation filed under an RFP over a page on no RFP, puts that RFP's Overview on the canvas. Only that press moves the page (audit B4): ⌘⇧J, a link arriving at full size, and an RFP page keep the page where it is.
