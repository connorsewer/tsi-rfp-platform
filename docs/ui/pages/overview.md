# Overview

`/rfps/[id]/overview` · D-193 · New

## Job
Tell someone walking in cold what the opportunity is, what the analysis says and how far along it is, in one calm column.

## Users and the act it leads to
Leadership and Connor first, then anyone on the RFP with nothing to do in its current stage (they land here). No act on the page: every figure, finding and next step links to the page that owns it.

## Layout
Story layout: one column, `PageFrame width="wide"`, 32 px between sections. No page title: the RFP header is the title row. Each section is drawn only when it has something to say. Sections settle in 30 ms apart (fade and a 3 px rise over `dur-2`); none under reduced motion.

```
+----------------------------------------------------------------------------------+
| Harbor County · RFP · Healthcare · CRM 4412            | Decision                |
| "From the buyer's" scope sentence [p. 4]               | Pursue                  |
| Estimated value · Term · Due · Submit by               | Recorded by Nikki, Oct 2|
|                                                        | System · also recommended (meter)
+----------------------------------------------------------------------------------+
| 23 days left | 18 / 62 approved | 40 / 44 mandatory | 6 / 6 gates | 3 open | $4.12 |
+----------------------------------------------------------------------------------+
| How far along                         Approved — Drafted — The plan's pace - -   |
| [Triage][Plan][  Draft   ]|Today [ Review · Submit (planned, dashed) ]           |
| (lines)                                                                          |
| 11 answers behind the plan's pace. ...                                           |
+----------------------------------------------------------------------------------+
| The analysis  System      From the decision package, Oct 2. Open Decision        |
| Eligibility | Attractiveness | Delivery | Risk                                   |
| Fit | Support tier | Win themes                                                  |
+----------------------------------------------------------------------------------+
| What the system noticed  System  (at most three; "Open →")                       |
+----------------------------------------------------------------------------------+
| Next up (five, blue dot = yours)        | Done (milestones, newest first)        |
+----------------------------------------------------------------------------------+
```

## Sections
1. **The brief.** Left: issuer, type and line, CRM record; the buyer's scope sentence in `font-reading text-reading` inside `OutsideWords` with its cite pill (opens the evidence panel); value, term, due, submit method. Right (`surface-subtle`): the one `figure`-size word on the page, a person's (the decision, the outcome once closed, or "Not yet recorded"), who and when, then the System mark, the system's recommendation with its confidence meter (dashed while undecided) and the system's read (the package's executive summary, three sentences at most).
2. **Measures.** Up to six links in one row, no cards: days left (closed: intake to submit), answers approved, mandatory met, gates decided, expert questions, AI spend with a stacked bar by stage in data grays. Each link's name says the count in words; the figure is never blue.
3. **How far along** ("How it ran" once closed). The one time chart (DESIGN.md Layout): stage band, plan milestones, approved and drafted by day, the plan's pace, Today. The drawing is hidden from assistive tech; the sentence under it is its text. At phone width the drafted line and milestone names drop.
4. **The analysis.** Labeled System. Eligibility (with the gate chip, the page's one governance hue), Attractiveness, Delivery, Risk: level, one reason, the judge's score out of 5. Then fit, the support tier (assigned, or the system's suggestion dashed with "Not assigned yet") and win themes. "Fields or gates changed since" when the package is behind the records.
5. **What the system noticed.** Labeled System. At most three findings already stored: final QA's read, consistency changes waiting, addendum answers not handled, buyer questions suggested before the questions deadline. Each has "Open" and, while Ask is on, "Ask about this", which pins the finding to Ask's tray (kind `finding`, read through the Overview's view as the person). None: not drawn. Not drawn once closed.
6. **Next up · Done.** Next up: the RFP's open acts across its people in Today's order, at most five, then "N more open items on Today"; waiting items as one "Waiting on others" line. The viewer's own carry the blue dot and say "yours" to assistive tech; overdue and today are neutral bold. Done: milestones only, newest first, then "All activity".

## Reads
`rfpOverview` (`src/lib/rfp/overview.ts`): stored records only, no model call. Ask reads the same through `views/overview.ts`, the buyer's words and the system's reads marked.

## Ask
- Empty state on this page (`overviewMoves`): "Brief me in three sentences"; "Why did we decide <decision>?" (before a decision "What would change the recommendation?", won "What won it for us?", lost "What cost us the award?"); "What could stop us submitting on time?" (closed: "What should we reuse next time?").
- Pressing Full size where it has a canvas (R9 "three"), on a person's conversation filed under an RFP over a page on no RFP, puts that RFP's Overview on the canvas. Only that press moves the page (audit B4): ⌘⇧J, a link arriving at full size, and an RFP page keep the page where it is.

## Header line
After "The RFP" in the header: "18 of 62 approved" once drafting has started; closed, the value (won) and the answers marked for reuse. The viewer's own "N need you" stays on "The RFP" drawer trigger, so the RFP has one "your move" line.
