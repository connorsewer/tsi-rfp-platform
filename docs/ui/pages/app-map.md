# App map

How a person moves through Signet, and which page owns each key fact and act. It is the cross-page half of DESIGN rule 6 ("one fact, one place"): rule 6 keeps a fact once per screen, this map keeps it once per app. The page charters in [`charters.md`](charters.md) point here for their "Not here" lines.

**How to read it.** The owner is the one page where a fact is stated in full or an act is taken. Every other page shows a link or a one-line pointer to the owner, never a second copy of the figure and never a second form for the act. Where a page needs the owner's act in reach (Today embeds a decision form), it renders the owner's component, not its own.

This describes the app as it should be under rule 6 across pages. Where the cross-page review proposes moving something to a different stage or renaming a place, the map keeps today's home and the proposal is under [Open questions for Connor](#open-questions-for-connor) at the end.

## While team features are off (D-619)

The workspace switch `team_features` is off. This map and the charters still describe the full app; while the switch is off, read them with these changes (`src/lib/shell/team-features.ts`):

- **Hidden pages.** Decision, Go/no-go summary, Buyer Q&A, Expert questions, Final QA, Debrief and Insights. Each one opens Draft › Document instead (Insights opens Today). A hidden page owns nothing while it is hidden, so no other page links to it or counts toward it.
- **Bid steps kept.** Plan & assign and the Submit Checklist still open, because they hold steps of a bid (D-545). D-636 placed them: Plan is Draft's last view (Draft › Plan) and the Checklist is Submit's last view, so the crumb, the lit step and the lit tab name one stage.
- **Nobody is asked for a person (D-650).** No page or Today row asks for a deal owner, a lead or an expert, and none says one is missing; a value that is set still shows. Writers stay: Assign questions gives questions to a writer. So a Triage RFP is no longer sent to Plan, under Draft, to name an owner.
- **Start (D-650).** Start sits apart from the stages, as part of the Overview: it lights the Overview tab and its crumb reads Overview › Start.
- **While hidden, these items describe the full app:** Journey C items 8 (Plan's owner and lead), 15 to 18 (Review, Buyer Q&A, Final QA) and 22 (Debrief) still read as the app with the switch on.
- **The stage bar** shows Triage, Draft and Submit (#1319). A stage left with no shown view goes.

## Facts and acts that appear everywhere

| Fact or act | Owner | Everywhere else |
|---|---|---|
| RFP name, tier, line of business, deadline with countdown, owner, decision word, "The RFP" | RFP header (values only; the tier act and the SLA are Decision's) | Never restated as a card or tile. A section repeats one only to add who, when or what changed. The header holds no counts. |
| Stage progress; the one Your next step chip (D-289) | Stage bar; the header's second row, beside the late chip and "not confirmed", at 1280 and at 400 (#851, D-354) | Overview may show the move as a card (rule 3). The page that owns the act says it as plain text. No other page repeats it. |
| The recorded decision (Pursue or Pass) | Triage › Decision | Overview shows it once as its one figure. The header shows the word. |
| Signet's read on a decision, a trust state or a claim | The page that owns the act it informs | Always labelled as Signet's and as a suggestion. |
| Library review progress (to review, in review, unreviewed, stale, approved; the top-100's "x of y reviewed") | One shared count, `libraryReviewProgress()` (`src/lib/library/review-progress.ts`), drawn by Library › To review | Today's top-100 row, the To review tab and Entries' count line render the same count in the same words ("76 to review", `REVIEW_COUNT_WORDS`). "Waiting" is not a library count word. The rail's Library badge counts Library › From RFPs (D-171), not review progress. |
| A person's queue | Today | The rail's badge counts the same queue. Overview links to it; it never lists the rows. |
| Drafted count | Stage bar | Other Draft pages say what is left ("82 not drafted"), never "x of y" again. |
| AI runs and spend | Activity | Overview's tile and System's spend line call the same count. |
| Support tier | Decision (the act), RFP header (the value) | Plan's "Confirm tier and plan" step, only until the plan is confirmed. |
| Late mark (D-332) | `LateMark` and `lateWords` (`src/components/tsi/deadline-chip.tsx`, `src/lib/rfp/deadline-state.ts`) | One word, "Late", with the time ("Late 7 days", "Late 1 day", "Late today"), as the filled ink chip with a clock; blue when it is the person's own (D-355: `isPersonsOwn` in `src/lib/rfp/mine.ts`, on the RFP's team or an open act of theirs on it waits on them). Today, the rail, the RFP header, RFPs (the Deadline cell and Next action) and Insights' due table all read it, so one lateness is blue on every page when the RFP is the viewer's own and ink on every page when it is not. No exception. A step's own lateness (a Today act, an RFP's next step, the intake queue, two days from arrival) is read by `stepLateWords` alone, so it is late on every page that shows it: RFPs' Next action carries the mark when the Deadline cell carries none (no deadline, or one still ahead), and Intake's oldest open item, once past its two days, carries the mark on its row ("Late 41 days" under its Received day) while the count line stays a count (D-355). Never "Overdue", "past due" or "deadline was". The rail says only "Late" (its tooltip and screen reader say the days). Where every row of a card is late, its count line says so once ("5 tasks, all late") and the rows carry no mark. "At risk" is health, said only in the Stage cell. |
| Due soon / late window (D-332) | `dueWithin` (`src/lib/rfp/deadline-state.ts`) | RFPs' "Due in 3 days" and Insights' "Due in 30 days" read it. Late is never due soon. |
| Whether an expert question still counts (D-332) | `asksLive` (`src/lib/rfp/deadline-state.ts`) | Today's rule (D-304) everywhere: once the RFP's deadline has gone by, or it is sent or closed, an open question is neither waiting nor late. RFPs' "Awaiting an expert", Overview, Review, Draft and Ask read it. Review still lists the question and says once, over the list, that the deadline has passed. |
| The always-human form (rationale, "Records as", the primary button) | The owning page for each act, one layout | Today and the Library embed the owner's form. |

## Journey A: the day

Nikki and the writers. The job is to see what needs me and clear it without losing the thread.

1. **[Today](charters.md#today--today)** owns the person's queue (Needs me, Waiting, Done today), its order and the late mark (D-332). Each row opens the act's home page or embeds that page's form for the intake, pursue and trust decisions. It never keeps a copy of the decision.
2. **The act's home page** (Intake item, Decision, Library › To review, Plan, Review, a department's page) owns the act and its evidence. Today only points in: a "Remind <expert>" or "Remind Finance" line (D-304, D-409) opens the expert question or the department's page.
3. **Rail "Your RFPs"** is links only.
4. **Rail footer** owns density. Settings does not repeat them.
5. **[Help](charters.md#help--help)** (`/help`, from the rail footer) owns the "How do I…" answers and the What is new list (D-345). The person menu, ⌘K and Ask's `app_help` point to it or read the same lists.
6. **[Feedback](charters.md#feedback--feedback)** (`/feedback`) owns what a person sent and everyone's feedback. It is reached from the top bar's Feedback button; nothing else owns it, and it is not a rail place.

## Journey B: intake to triage

A notice arrives and someone decides whether it is an RFP.

1. **[Intake](charters.md#intake--intake)** owns what arrived and what Signet read of it, shown as a suggestion. Its primary act is deciding the oldest waiting item. Adding an item by hand is a secondary act. The waiting queue is oldest first, in the same order on Today, Intake and Intake item.
2. **[Intake item](charters.md#intake-item--intakeintake_event_id)** owns the intake outcome form (convert, add to an RFP, route, park, close) and the source file. This is the only intake form. Today embeds it.
3. **Convert** creates the RFP and lands on its Overview.
4. **Intake settings** (mailbox, portal watch) are reached from the Mailbox menu on Intake. Their configuration lives in Settings › System.

## Journey C: an RFP, in stage order

Triage, Plan & assign, Draft, Review, Submit, Debrief, with Overview and Activity either side of the stages.

1. **Header (every page)** shows name, tier, line of business, deadline, owner and decision word as values. No counts, no acts.
2. **Stage bar (every page)** owns stage progress and the working line; the one Your next step chip sits in the header's second row (D-289, D-354). The viewed stage and the current stage are shown differently.
3. **[Overview](charters.md#overview--rfpsrfp_idoverview)** owns the brief (buyer and submit-by), the recorded-decision figure, Where it stands (the KPIs), How far along (the one run chart) and a five-line activity digest. It carries one line for the analysis ("gates decided · risk · Open Decision") with a link to Decision. It takes no act of its own: its Your next step card renders the stage bar's move with the owning page's button, and that is the only act on the page. It does not hold the tier (the header's), Signet's read (Decision's) or the person's queue (Today's; Overview links to it).
4. **Triage › Files and checks** owns the buyer's files, "Read the RFP again" (only here) and the triage attestation.
5. **Triage › Requirements** owns the requirements, their kind, the gates, gate dispositions and "Add question".
6. **Triage › Fields** owns the extracted fields and their confirmation, including "fill the missing ones".
7. **Triage › Decision** owns the decision package (summary, deadline and SLA, gates, attractiveness, delivery, risk, contract terms, the tier act and the SLA, missing info), the pursue decision act, and the go/no-go summary page behind it. Audit trail is a link to Activity.
8. **Plan & assign** owns owner, lead, writers and question assignment (one act name: "Assign a deal owner and lead"), the project plan, the kick-off answers and the milestones. It does not restate the deadline, client or tier; those stay with the header. Before the plan is confirmed, Plan's "Confirm tier and plan" step confirms the tier with the plan (Export's Branded proposal row links there); after that the tier is the header's value and changing it is Decision's (Support tier).
9. **Draft › Answers** owns each answer's draft, writer and drafting notes, and the "Draft all" batch. Draft › Document shows the same Draft all component; it is one act. "Ask the buyer" on an answer is a link to buyer Q&A.
10. **Draft › Document** owns the read-through of the whole response as the buyer will see it. It links to Overview for the brief.
11. **Draft › Library used** owns per-RFP citation trust (the same trust words as the Library) and sending cited entries for review.
12. **Draft › Facts registry** is Library › Facts' table with the "Used in this RFP" preset: it shows the facts this RFP's answers use and the conflicts among them. Library › Facts owns the facts.
13. **Draft › Proposal** owns the cover, letter, contact and executive-summary fields. It says what is still missing as a count with a jump link, not as a second list. Its side card says whether the file carries a compliance matrix and links to it.
    - **[Draft › Compliance matrix](charters.md#compliance-matrix--rfpsrfp_iddraftingmatrix) (D-298, D-332)** owns the compliance matrix carried in the response and the switch that includes it (`matrix_switch`). It has a tab only while the RFP has one, or while the page is open. Requirements and Proposal link to it; Submit › Checklist holds its one blocking row ("Every row of the compliance matrix says where it's answered and what Comply says").
14. **Draft › Proposed changes** owns every change still waiting on this RFP's answers (from drafting notes, the consistency pass or a Word copy). It has no tab of its own: counts on Answers, Overview and Ask link to it, and when nothing waits it shows one line under the Answers tab (whether it redirects instead is open question 7).
15. **Review › To approve** owns answer approval.
16. **Review › Expert questions** owns expert questions, recording the expert's answer and, in its Reviewer packets view (`?view=packets`), the packets sent. The expert's own page is the packet at `/r/[token]`.
17. **Plan & assign › Buyer Q&A** (D-251, moved from Review) owns the questions to ask the buyer and the questions deadline.
18. **Review › Final QA** owns the last whole-response read and its sign-off.
19. **Submit › Checklist** owns readiness, the authorization act, the receipt and the mandatory-requirements list (x of y met, its Excel file). "Compliance matrix" names only Draft's D-298 table (D-332). While the deadline is behind an open RFP it also leads with "Did this go out?", the same form Today holds, since Overview, the stage bar and RFPs send that move here (cohesion pick D1, 10-26).
20. **Submit › Export** (Submit's tabs run Export, Exhibits, Checklist) owns the files the buyer gets (the branded proposal, separate files, portal answers and the buyer's filled workbooks), the team's review copy and working copy (card "For the team", D-581) and the CRM file. The branded proposal's file is here too (D-251); Draft › Proposal says "Continue to Export". The header Export menu is a shortcut that opens the same list. Changes read back from a returned Word copy are reviewed on `export/changes/[import_id]`.
21. **Submit › Exhibits** (D-251) owns TSI's own attachments and forms, each tied to a requirement. The Requirements filter, Plan's card and the Submit checklist point to it.
22. **Debrief** owns the outcome and the debrief marks. If no receipt is on the record it points to the Submit checklist.
23. **Activity** owns the full event record, filters and AI runs. Overview shows five lines of it.

## Journey D: library upkeep

1. **Today › "Continue the top-100 review"** leads to Library › To review.
2. **[Library › Entries](charters.md#library-entries--content)** owns the list of entries, tags, bulk clean-up and export.
3. **Library entry** owns one entry's text, tags, owner and recheck, and offers "Record trust decision", which opens the To review form for that entry. Compare two answers hangs off it.
4. **Library › To review** owns the trust decision. It is the one trust form.
5. **Library › From RFPs** owns answers proposed back from RFPs and the Word copies of the library (`content/changes/[import_id]`).
6. **Library › Facts** owns the registry of company facts, their source and their proof.
7. **Library › Owners** owns topics with no expert. The expert list is owned by People.
8. **Library › Draft an answer** (`/content/search`) owns ad-hoc drafting from the library. It is reached from Entries' header, and Entries' tab stays lit on it.

## Journey E: the expert

1. **Email** carries the link to the packet.
2. **Packet (`/r/[token]`)** owns the question, the proposed answer with its sources, the checks flagged and the expert's reply. Only the expert and the person who asked see the reply.
3. **Back in Review › Expert questions**, the requester sees the reply and records the answer. The packet is read-only for everything else.

## Journey F: leadership and admin

1. **RFPs** owns the portfolio table and "Add RFP".
2. **Insights** (Leadership, Library, Team views) owns trends and KPIs. It restates no live RFP fact beyond the 30-day list.
3. **People** owns the directory, subject areas, who owns what, away status and the departments with their members (D-408). **A department's page** (`/people/departments/[id]`) owns what is with that department now and its Copy reminder (D-409); Requirements owns sending a gate to a department and recording its answer, and Today's "Remind Finance" line points to the department's page.
4. **Settings › Workspace** (was Team, D-251) owns the organization, sign-in, roles, the admin-edit switch and time zone. Row density is in the rail footer.
5. **Settings › Policy** owns policy values and their approvers.
6. **Settings › CRM** owns the CRM import.
7. **Settings › Agents** owns agent connection, keys and routines.
8. **Settings › System** owns providers and spend, feature switches and health. Its sub-pages (Activity, Flagged answers, Label checks) sit under one crumb "Settings › System › …".
9. **Sign-in and Welcome** own getting a person into the app. Nothing else owns it.

## Open questions for Connor

Each of these is a move or a rename the cross-page review proposes. None is decided; the map above keeps today's home.

1. ~~**Move buyer Q&A to Plan & assign (or Draft).**~~ Done (D-251). Today it is under Review, but the questions deadline is a planning fact and "Ask the buyer" on Draft already links to it. (X-3, D-11)
2. ~~**Put Exhibits under Submit (or Plan) as a view of that stage.**~~ Done (D-251). Today it is an icon tab; four places mention forms and exhibits and none owns them. (X-1, X-3)
3. ~~**Make Submit › Export own every file that leaves the app, the proposal Word file included.** Today the buyer's file can be downloaded from the header menu, Draft › Proposal and Submit › Export. Proposal's download would become "Continue to Export".~~ Done (D-251). (X-3)
4. ~~**Order Submit's tabs Export, then Checklist.**~~ Done: Export, Exhibits, Checklist. (X-3)
5. ~~Rename Settings › Team to "Workspace".~~ Done (D-251): time zone stays; Display is in the rail footer.
6. ~~**Turn Draft › Facts registry into a link or filter into Library › Facts.**~~ Done (D-251): one table, "Used in this RFP" preset. (X-2)
7. **Decide what Draft's Proposed changes is.** Decide whether it is a Draft view with its own tab, or whether its route redirects to Answers; today it has no tab and often shows only "Nothing is waiting". (D-1)
8. ~~**Give Draft an answer a tab, or file it under Entries.**~~ Done: a button in Entries' header, Entries lit. (L-11, X-10)
9. ~~**Where the stage bar shows the viewed stage versus the current stage.**~~ Done: the blue disc marks the current stage and an underline the viewed one. (D-2, S-10)
10. ~~**May an expert approve an answer past a blocked claim?**~~ Done (D-253): no. With a blocked claim, the packet drops "Approve as written" for one line naming who clears it, and the server refuses the approve. (S-1)
