# Page charters

A charter says what a page is for, so "does this belong here?" has an answer. It names the page's job, its one primary act, its regions in order, what lives elsewhere, and how much the page may hold at 1280 wide before something has to fold or move. DESIGN.md says how things are drawn; a charter says what goes on the page.
Each charter reads as the page should be, not as the screen is today. Where the 2026-10-16 baseline found a strain the page can fix on its own, the charter holds the fixed form. Ownership across pages is in [`app-map.md`](app-map.md); "Not here" lines link to it.
The per-PR page fit step reads the charter of every page a PR touches, and the twice-weekly design check-in reads them all against the running app.
A PR that changes a page's job, regions or budget updates that page's charter in the same PR. A PR that stays inside a charter needs no edit here.
A view, facet or segment with nothing in it is hidden, not drawn as an empty state; rule 10's empty state is for a region the person expects to fill.
Every page listed in `src/lib/design/v2-coverage.ts` that draws something has one charter (52). The three redirects (`/`, `/work`, `/rfps/[rfp_id]`) have none.
While team features are off (D-619), some pages are hidden and say so under their heading; the [app map](app-map.md#while-team-features-are-off-d-619) lists them.

## Shell (every page)

The frame around every page. A PR that adds anything to it (a top-bar button, a rail item, a header fact, a stage-bar item) edits this section in the same PR and shows Connor whole-page shots first.

### Top bar
- **Job:** Say where the person is and give the two ways to go anywhere: search and Ask.
- **Regions, in order:** breadcrumb (place › record, drawn on landing pages too), then at the inline end Search (⌘K), Feedback, Ask Signet (⌘J). Nothing else.
- **Not here:** Page acts (they are in the page's title row); counts.
- **Budget:** Three controls at the end. A new control replaces one or moves into a menu.

### Rail
- **Job:** The places (Today, RFPs, Intake, Library, People, Insights, Settings) and the person's live RFPs.
- **Regions, in order:** places with one count each (the same count the place's page shows), Live RFPs, footer (person, display, guidance).
- **Budget:** Seven places. A new place is a charter change for the app map first.
- **Late (D-332):** a live RFP whose deadline has gone by carries the late chip with the one word "Late", no days, so its name keeps its one line. This is the one place the days are left off; the link says them to a screen reader ("SGI RFP 26-26, Late 7 days").

### RFP header
- **Job:** Name the RFP and show its standing facts: tier and line of business, deadline with countdown, owner, decision word, The RFP.
- **Not here:** Counts (files, requirements, drafted) and inline acts (rule 3). The header shows tier and deadline as values; the tier act and the SLA are Decision's.
- **Budget:** Two rows at every width (D-332). Row 1 is the name alone, two lines at most with "…" (three on a phone, D-354; the full name is its title and accessible name). Row 2 is the facts and acts: the deadline chip (and "not confirmed" while it is), tier, line of business, Your next step (D-289: in the facts row, under the name), then The RFP, More and Export at the right.
- **Folds:** Where the pane is narrower than @5xl (1024 px), The RFP and Export move into More (Export as a headed group), so Export is one press deeper there on purpose: the facts row stays one row (D-332). On a phone (narrower than @xl) More sits beside the name and holds tier and line of business (its first line, under the full name), "Deadline not confirmed. Confirm it on Fields" while it is, The RFP and Export as a headed group (no menu inside a menu); row 2 is the deadline and Your next step on one line (D-354): the chip shows the act alone with its arrow, its words give way with "…" rather than wrap, and on the act's own page it is not drawn. More and Your next step answer a 44 px press; the deadline chip is not pressable.

### Stage bar
- **Job:** The RFP's map: where it is, where the person is, what comes next.
- **Regions:** the numbered stages with their labels, Overview and Activity, and the one "Waiting on you" line. Start lights Overview (D-650).
- **Words (E-51, D-650):** the person's next step is called "Your next step" on every page and in these docs (the chip, the Overview's and Start's lead). "Your move" is the old name in D-289 and earlier decisions. A press that opens it says "Open <view>", the view it lands on (`openWords`).
- **Budget at 1280:** With the rail open every stage keeps its label; only Overview and Activity may fold to their icons. Past that the bar folds in steps (counts, then other stages' labels) only when the pane really overflows, and the current and the viewed stage keep theirs. A new item in the bar must still fit at 1280 with the rail open.

### Lite bar (D-516)
- **Job:** The same map as the stage bar for a person who chose Lite: five tabs (Start, Plan, Draft, Sign-off, Send), Go or no-go apart at the end, and Full to go back (also Use Full in the header More menu, so the way back is in view on a phone).
- **Regions:** the tabs, the one working line, and under the tab on screen its views, until that tab's own page holds the work.
- **Not here:** a stepper, a "the RFP is here" dot, counts. Start says where the RFP is.
- **Budget:** All tabs keep their labels at 1280 with the rail open. On a phone the tabs scroll and Full stays in view.

### Ask dock
- **Job:** The conversation with Signet beside the page.
- **Budget:** Opening it never hides the page's primary act; the shell folds by rule 11.

## Today and Intake

### Today · `/today`
- **Job:** Show everything waiting on this person, ordered by urgency, and let them clear it one act at a time without leaving the page.
- **Who, how often:** Nikki and the writers, first screen of the day and between tasks.
- **Primary act:** Record the selected item's outcome. If something is missing the press says so beside the button and focuses the field (rule 7). "Skip for now" is the one secondary; "Open in Intake" is a quiet link.
- **Regions, in order:**
  - Title row at the head of the list column: icon tile, Today, the date and nothing else. The counts are in the tabs and the rail badge.
  - Tabs Needs me, Waiting, Done today, with a kind filter only when more than one kind is queued.
  - Queue grouped Overdue, This week, Anytime. A row in the Overdue group carries no Overdue chip.
  - Detail pane (a Workbench, DESIGN.md Components): one title at `title-sm` naming the selected item with its facts line, then that item's evidence, then the owning page's form. An intake act titles its form by the one item it records ("Item 1 of 4").
- **Not here:** The decision forms and their rules are owned by Intake item, Decision and Library › To review ([app-map](app-map.md#journey-a-the-day)). Today embeds them. No batch heading over a single-item form.
- **Remind lines (D-304, D-409):** "Remind <expert>" and "Remind Finance" rows for the person who sent asks that are late or due within a day, at most a few, then one "N more" row. A department's line opens its page.
- **Budget at 1280:** Queue rows show a tile, a title, one meta line and one chip. Detail pane holds one item: at most one evidence block, one form, one pinned footer. One primary, one secondary (Skip for now). No "Open in Intake" twice.

### Intake · `/intake`
- **Job:** Triage incoming notices so none wait undecided.
- **Who, how often:** Nikki, daily; others when the mailbox is busy.
- **Primary act:** Decide the oldest waiting item (opens it). When nothing waits, the button is still there and the press says so. "New intake" is the secondary. The button reads "Decide the oldest of 4" when more than one waits. No Ask way by design (navigation only).
- **Regions, in order:**
  - Title row: Intake, count line ("4 from the shared mailbox · 3 not read by Signet yet · the oldest is Late 41 days": intake work is due two days after it arrives, as on Today, D-355), Mailbox menu (icon at 400), New intake, Decide the oldest. At 400 the primary stays beside the title and the other two wrap under it.
  - Toolbar on one row: To review and All, search.
  - Full-bleed table: Received, Subject, Signet's read.
- **Not here:** The outcome form lives on [Intake item](#intake-item--intakeintake_event_id). Mailbox and portal configuration live in Settings › System. Signet's read here is a short suggestion; its evidence is on the item.
- **Budget at 1280:** Four columns at most; Source is dropped when every row shares it and said once in the count line. Bold and a dot mark unread rows, which is how the count line's "3 not read by Signet yet" is found. Signet's read is one word plus "suggested" and, for a read row, a small muted confidence and fit cue under it; unread rows leave it empty. One primary and one secondary in the title row, even at 400.

### Intake item · `/intake/[intake_event_id]`
- **Job:** Decide what happens to one notice and record who decided and why.
- **Who, how often:** Whoever triages, once per notice.
- **Primary act:** Record outcome. Pressed early, it names what is missing (an outcome or a target RFP) and focuses it.
- **Regions, in order:**
  - List column (a Workbench): the page title Intake, then filter and search, then the waiting items, the selected one marked.
  - Detail title row: title at `title-sm`, one facts line (received, source), nothing repeated in tabs below.
  - Signet's read: one block, "Not read yet" with "Read it now" as a quiet link, or the read with its evidence.
  - Decision: outcome choices as the flat radio list the trust form uses, Why, "Records as", Record outcome, in that order.
  - Source and Activity tabs, with only what the header does not already say.
- **Not here:** The queue and its Signet's read per row are on [Intake](#intake--intake). Converting creates the RFP; its work starts on Overview.
- **Budget at 1280:** List column about 320 px. Detail: one block for the read, one for the decision. Six outcome choices at most, shown compact. One primary (Record outcome); "Read it now" is a text link. No status line floating under the title.

## Places

### RFPs · `/rfps`
- **Job:** List the live RFPs with what each needs next, and let a person find or add one.
- **Who, how often:** Everyone, daily; leadership for a quick read of the pipeline.
- **Primary act:** Open an RFP. "Add RFP" is the primary only because this place's main creating job is adding; if input is missing the press names it.
- **Regions, in order:**
  - Title row: RFPs, count line ("3 RFPs · 2 in Triage"), Add RFP.
  - Toolbar on one row: views, search, Columns, Export CSV.
  - Full-bleed table: Name and issuer, Stage with schedule word, Deadline, Next action, row menu.
- **Not here:** Tier, owner and decision are the RFP header's ([app-map](app-map.md#journey-c-an-rfp-in-stage-order)); the table links to them. Trends are Insights'.
- **Budget at 1280:** Five columns at most. Next action states its own reason and never repeats the deadline; its own due day is plain words, or the late mark when the step is late and the Deadline cell has none (D-355). At 400 the row shows the same schedule word as at 1280. One primary, one secondary (Export CSV).

### Insights · `/insights`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Give leadership a read of pipeline health: where RFPs are, what is due, how bids end.
- **Who, how often:** Leadership and Nikki, weekly.
- **Primary act:** Read. The one secondary is Export in the header (D-327): a summary workbook or every RFP behind the numbers. Each card with rows has Download, a quiet button in its band, for its own sheet. Tiles that open a list carry a chevron.
- **Regions, in order:**
  - Tab row Leadership, Library, Team, Data to fix; title row with one facts line ("As of Oct 16 · 3 live RFPs").
  - Leadership and Team: the filter row (D-327), facet menus Period, Company and, on Team, Writer, in the URL; Clear filters while one is set. Under it, sentences only when they apply: what Period leaves alone, and what the filter leaves out ("1 RFP with no company is left out."). A filter nothing matches is one sentence with Clear filters, never a page of zeros. Data to fix says it is not filtered; Library has no row.
  - KPI strip of four figures.
  - Press a bar (D-327): a bar row with something in it, and a tile that opens a list, ends in a quiet chevron; no line explains it (D-362). A row opens a side panel (bottom sheet on a phone) of what it counts, in the URL; the open row keeps the selected surface and a left rule.
  - Cards: Where the open RFPs are, From received to won, Wins and losses by quarter, Why bids were passed. A card with nothing yet is band plus one sentence, and the grid pairs up the cards that have data.
  - Due in the next 30 days.
- **Not here:** Live RFP facts (decision, owner, tier) are the RFP's own. This page restates none beyond the 30-day list.
- **Budget at 1280:** KPI strip and the first two populated cards above the fold. No blank chart frames. Bar rows in sibling cards share one label width. One hairline around the KPIs. No act buttons beyond Export and the cards' Download; a card with nothing yet has no Download.

### People · `/people`
- **Job:** Say who is on the team, which subject areas they own and which departments they are in, so work can be routed.
- **Who, how often:** Nikki and a super admin, now and then.
- **Primary act:** Add a person. If topics are unassigned, Add a subject area is the Subject areas band's action. The line "13 library topics have no area yet" sits inside the card body, with "Add a subject area" beside it once areas exist. Every add act is spelled "Add a …" (D-449, P-36).
- **Regions, in order:**
  - Title row: People, count line.
  - Subject areas card: the topics sentence and its act, or the empty sentence and Add a subject area inside the body.
  - Departments card (D-408): each department, its members and, for a writer, Edit members. The count line says once when departments have no members ("5 departments, none has members yet", "3 of 5 departments have no members"); when none has members, the rows draw nothing for it (D-449, P-36).
  - Everyone card: Name (with department under it at 400), Department, Owns, Backs up, away state. Department shows Signet's departments only, the Departments card's meaning; someone in none says "No department", with what the expert list gave them behind an (i) that names the next step (D-449, P-35).
- **Not here:** Sign-in, roles and the organization are Settings › Workspace ([app-map](app-map.md#journey-f-leadership-and-admin)). The list of topics with no expert is Library › Owners. A department's open items are its own page.
- **Budget at 1280:** Three cards (Subject areas, Departments, Everyone). Owns and Backs up are hidden while every value is 0. "Mark away" is a quiet text link or a row menu item, once per row. One primary (Add a person), one secondary.

### Department · `/people/departments/[department_id]`
- **Job:** Show what is with one department now (each open item, who sent it, its reply-by date) and who is in it (D-409).
- **Who, how often:** Nikki's team, the go-between, when a department is slow to answer; a viewer reads it.
- **Primary act:** Copy reminder, for a writer or super admin when items are open: it copies the message and records the copy; Signet sends nothing.
- **Regions, in order:**
  - Title row: the department's name and Copy reminder.
  - Open items card: each item's RFP, label, words, reply-by date with the late mark, who sent it, and the row's More (change the reply-by date, move to another department, take back).
  - Members card.
- **Not here:** The department's answer is recorded on Requirements, never here. Departments are added and renamed on People.
- **Budget at 1280:** Two cards. One primary (Copy reminder); every other act is in a row's More.

## Library

### Library: Entries · `/content`
- **Job:** Browse, filter and maintain the library of answer entries.
- **Who, how often:** Nikki and writers, daily to weekly.
- **Primary act:** Open an entry. "Add" is the title-row act; if the file is missing the press says so.
- **Regions, in order:**
  - Tab row, then title row: tile, Entries, one facts line ("78 entries", with review counts; the last import is on Settings › CRM, D-362), Add menu, Export menu.
  - Count line, once ("1 approved · 3 in review · 72 unreviewed · 1 stale", the same numbers Today and To review add up to "76 to review").
  - One toolbar row (D-258 part 2): View (All entries, Assigned to me, or a person's cleanup list, so their own cleanup is one choice; D-264 saved views, with Save this view… and, for the view that is on, Assign and Archive), search, the count, then Filter (a submenu per facet, each value with its count: Trust, Line of business, Topic, Owner, Cleanup, Type, Origin), Sort, Show as (List or Table), Find and replace; Columns with the table. In a cleanup list the count says where the selected entry sits ("entry 3 of 41"). Two picked offer Compare.
  - Filters on, as one row of neutral chips under the toolbar ("Trust: In review · 3", each removable) with Clear filters.
  - Full-bleed reading list (D-258, DESIGN.md Reading list): each entry's question, the answer's first two lines, one meta line and Used; flat in Most used, Recently used and search, grouped under trust headings in the other sorts. Show as › Table shows the table instead: Title, Trust, Topic, Line of business, Used.
  - In a cleanup list each row adds a reason line: the flag that put it there, then what the pass found ("Facts to check · Check this figure: …").
  - Preview (a row picked, D-258 part 3): trust and the question, the answer (opened from a search, its words marked), then Copy answer (C) and Open entry; Library cleanup flags (open with what was found, or settled with who and when); the entry's facts folded under "About this entry". When fresh rows drop the previewed entry, the row that took its place opens.
- **Not here:** Facts to check are on Library › Facts. Review progress is the shared Library count. "Run cleanup" and "Add a submitted proposal" are in the Add menu; what a proposal offers is decided on From RFPs. "Draft an answer" is a button beside Add (D-251), not a tab.
- **Budget at 1280:** One facts line and one count line above the toolbar, never "78" more than once. A reading row is five lines at most: question two, answer two, meta one (six in a cleanup list, with its reason line); the trust heading says the verdict once for its rows. In the table, five columns; Topic and Line of business drop before Title truncates. Trust is a quiet word for the majority, a chip for exceptions.

### Library entry · `/content/[id]`
- **Job:** Read one entry and record its trust decision, owner and tags.
- **Who, how often:** Reviewers and writers, per entry.
- **Primary act:** Record trust decision (goes to Library › To review with this entry selected). If a reason is required and missing, the press says so.
- **Regions, in order:**
  - Tab row kept, Entries lit; title row with the question (up to three lines at 400) and a facts line with trust only.
  - Answer card: Edit, Copy answer and Record trust decision in the band; the answer below. On a phone the band holds Record trust decision only, and Edit and Copy answer wait in More (UI review PR 10).
  - Opened from a cleanup list (D-258 part 4): a bar under the title with the list's name (back to it), where the entry sits ("entry 2 of 5", or "Settled, off the list · 4 left" once its flag is settled) and Previous and Next. Next is the primary only once the entry is settled.
  - One History section, closed, its band saying what it holds ("Cited in 2 drafts · 1 review"); open, it lists Cited in drafts, Drafts that looked at it and Reviews (D-256 names them for what they hold), each saying so in one sentence when empty.
  - Side card "About this entry": Details (Owner, Topic, Line of business, Type), Use (Used, From), Dates, Review (Recheck, who else reviews), then Library cleanup: every cleanup flag the entry carries, by its filter name, open or settled with who settled it and when, above what the cleanup pass found.
- **Not here:** The owner is stated once, in the side card. One client is a Library cleanup line, not a row of its own. Restricted shows only when set; their two acts share one quiet line in the side card (moving them into More needs the restricted form as a sheet). The trust form is Library › To review's ([app-map](app-map.md#journey-d-library-upkeep)).
- **Budget at 1280:** Main column plus one side card. Three acts in the band at most, one primary. Side card rows each have at most one quiet link.

### Compare two answers · `/content/[id]/compare/[other]`
- **Job:** Put two library answers side by side so a person can keep one, merge or drop the other.
- **Who, how often:** Reviewers, occasionally.
- **Primary act:** Resolve the pair (keep, merge or drop). If a choice is missing the press asks for it.
- **Regions, in order:**
  - Title row: Compare two answers, one line on how they relate.
  - The two answers with their differences marked.
  - The resolve controls, one set.
- **Not here:** Trust decisions stay on To review. Editing an answer is on the entry.
- **Budget at 1280:** Two columns of equal width, one set of controls, one primary. Long answers fall back to a plain side by side without word marks.

### Library: To review · `/content/review`
- **Job:** Work the review queue one entry at a time, recording a trust decision.
- **Who, how often:** Nikki and reviewers, daily until the first top-100 pass is done.
- **Primary act:** Record trust decision. If no choice is made the press names it and focuses the choices. After recording it opens the next entry.
- **Regions, in order:**
  - Title row: To review, "76 waiting". The title says that the rail badge counts what is the person's and this count is the whole queue.
  - List column (a Workbench): the title row, one filter select naming the current choice and its count, then two-line rows.
  - Detail: title at `title-sm` with "Full record" at its end, a facts line (state pill, "1 of 76", meta), Answer card (Edit and More at the band's end), Trust decision card.
- **Not here:** The entry's tags, owner and recheck are on the entry. Answers proposed from RFPs are on From RFPs.
- **Budget at 1280:** List about 320 px, one filter control. The decision form is compact: choices with a description on the selected one only, a Why field, "Records as", the button. One primary. Empty filters (a count of 0) are not drawn.

### Library: From RFPs · `/content/inbox`
- **Job:** Decide whether answers the Library does not have yet join it: answers from bids whose receipt is recorded (D-566), answers experts sent, and answers from a proposal added from the Library (D-254). The page, Help and What is new say who reaches it in one sentence, `FROM_RFPS_SENTENCE` (D-581).
- **Who, how often:** Nikki, after a bid's receipt is recorded; the person who added a proposal, after adding it.
- **Primary act:** Edit to add. When a claim blocks it, the blocker is shown first and the press explains; Reject is a ghost act.
- **Regions, in order:**
  - Title row: From RFPs, "1 answer to decide", and when edits were last compared, in the facts line. Acts: one More menu: "Compare edits" first, since it can fill the page, then the downloads while the page lists something (D-581, D-618).
  - Sent bids to add: bids sent since the Library was seeded with no proposal added and no receipt, each with Add the proposal and Skip (D-566).
  - Other people's approvals to confirm, facts to update, repeated edits, then one card per RFP or added proposal ("Proposal sent to Denver Health, Oct 1"): band with the name and count, the buyer's question, the checks that block (directly under the question), then the answer in a bounded block, then the acts.
  - What the Library took from RFPs, with Take back; then the loop's health.
- **Empty:** Only when nothing above lists anything, sent bids included. "Nothing waiting." When a bid's receipt is its next step (marked sent, or open past its deadline: Today's own tests, `receiptIsNext`) and it has approved answers, the line names the latest due ("… has 2 approved answers that join when its receipt is recorded"), with "Record the receipt" to that bid's Submit page; with several, it counts the rest. With none, the line is the one sentence and there is no act. A closed, no-bid or withdrawn bid, or one with no deadline, is never named (D-581).
- **Not here:** The trust decision on an entry already in the library is To review. The explainer for the page is one line, or a Tip.
- **Budget at 1280:** One card per RFP, content width equal to the other tabs. Blockers above the answer, not under it. One secondary and one ghost act per card; no loose line under the card.

### Library: Facts · `/content/facts`
- **Job:** Read and check the registry of company facts that answers are checked against.
- **Who, how often:** Nikki and writers, when an answer cites a number.
- **Primary act:** Check a fact that needs verification (opens it). Nothing is pressed if every fact is verified.
- **Regions, in order:**
  - Title row: Facts, "23 facts · 21 verified · 2 need verification".
  - Toolbar on one row: Proof, Check, Owner and Cycle facets, search; Sort, Export CSV and Add a fact at its end (D-534).
  - Full-bleed table: Fact, Value (with its unit), Source, Proof, Expert, Last checked, Next check (with the cycle beside it, on one line). Anyone signed in changes Expert, Last checked and the cycle in place. A keeping column whose rows all hold one value is not drawn; the line over the rows says the value once ("Proof is Verified unless the row says Needs verification. No fact has an expert yet. No fact is checked yet. Each fact is checked every year.", or "Every fact has Joana as expert." when every fact shares one); a column drops only when every row holds the same value, never "the same except the empty ones", and the count line keeps "N with no expert" while some facts have an expert and some do not, and the fact's panel keeps the same acts (L-34).
  - Certifications first, one set per company (D-602): each set's name, "No certifications yet" beside it while it is empty, and "Add a certification" under the name (D-618). While no certification has its own fact, the old one-line Certifications fact is what the check reads, and it lists under TSI U.S., never under Other facts: one home for certifications (D-618).
  - A fact's panel (opens from its row): the value, its source and proof; By company (TSI's value, then each company that keeps its own, with Change and Remove, then "Add a value for a company", D-547); who keeps it and the stewardship acts.
- **Not here:** The RFP's Draft › Facts registry reads this registry for one RFP ([app-map](app-map.md#journey-c-an-rfp-in-stage-order)). Disagreeing library answers are shown by a mark with a link, not stacked inside Value.
- **Budget at 1280:** Six columns: Source steps aside below 80rem and its word and note go under the fact's name. Value gets the width left after the fixed ones; Proof, Expert, Last checked and Next check are narrow fixed ones. Two lines per row (the name and its source); a date never wraps. "No expert" is not in the count line while it is true of every fact: the line over the rows says it.

### Library: Experts · `/content/owners`
- **Job:** Match entries with no owner to the expert whose topics cover them, and let a writer assign them.
- **Who, how often:** Nikki, when the library grows or new experts are added.
- **Primary act:** Assign, per expert group. "Assign all" sits in the By expert band only when there is more than one group. Viewers see the suggestions and one "Only writers" line.
- **Regions, in order:**
  - Title row: "Suggested experts" (the tab says "Experts"), "N entries matched to M experts by topic and line of business".
  - Card "By expert": one line on where matches come from, then a group per expert with its entries and Assign. Empty: the band says why and links to the Library or the expert list.
  - Card "Topics with no expert", only when topics have none: the topic count in the band, each topic a row (link, "N entries"), and "Open the expert list" as a secondary button in the band. Entries with no topic are in the facts line. With no groups and topics listed, the empty "By expert" card is left out.
- **Not here:** The expert list and subject areas are People's. Each entry's owner is shown on the entry.
- **Budget at 1280:** Two cards at pane width. One primary per group, one batch act in the band.

### Library: Draft an answer · `/content/search`
- **Job:** Type a buyer's question and get a drafted answer from library entries.
- **Who, how often:** Writers, occasionally outside an RFP.
- **Primary act:** Draft answer (the box's button, not named "Ask"). If the box is empty the press says what to type.
- **Regions, in order:**
  - Title row: Draft an answer, no tab lit but Entries' sibling.
  - Question box and its one button.
  - The drafted answer with its cited entries, once there is one; before that, "Questions buyers often ask" as pressable rows.
- **Not here:** Ask (the dock) is a different feature; the button does not use its name. Answers for an RFP are drafted on the RFP's Draft › Answers.
- **Budget at 1280:** One input, one primary. Sample questions are at most four rows, each with a hover and an arrow.

### Changes from Word (library) · `/content/changes/[import_id]`
- **Job:** Review the edits that came back in a Word copy of the library.
- **Who, how often:** Nikki, after sending the library out for edits.
- **Primary act:** Accept or reject each change. Accepting a change to an approved entry sends it back to review, and the press says so.
- **Regions, in order:**
  - Title row: Changes from Word.
  - File card: file name, who uploaded it and when, counts, "Back to the Library".
  - The change rows, each with its accept and reject.
- **Not here:** Edits to RFP answers come back on the RFP's [Changes from Word](#changes-from-word-rfp--rfpsrfp_idexportchangesimport_id). Trust decisions are To review.
- **Budget at 1280:** One card plus a list at 76ch. A file with no edits is one sentence in the card. One primary per change.

## Inside an RFP: frame and Triage

### Overview · `/rfps/[rfp_id]/overview`
- **Job:** Say where this RFP stands at a glance, and point to what to do next.
- **Who, how often:** Everyone on the RFP, on arrival; anyone with nothing to do in the current stage lands here.
- **Primary act:** The "your next step" button, if the person has one (rule 3). If it is blocked the press explains. Otherwise the page acts on nothing.
- **Regions, in order:**
  - Decision card: the RFP's full name leads as the brief line where the header clamps it (two lines at most, D-332), with the issuer if the name omits it and Submit by; then the recorded decision as the one figure, with who and when; last, one line for the analysis ("Risk high · Changed since the Sep 21 package · Open Decision", the one link), led by "Suggested: <word>" while nobody has decided. No read well, confidence or reasoning: those are Decision's. No separate Brief or Analysis card.
  - Where it stands: the KPIs on one figure size, in a grid that never leaves an orphan row (5 on one row from @xl, 6 as 3+3), one computed run count.
  - How far along: the run chart; while held (until a drafted or approved line has two points) its sentence is a footer line of Where it stands.
  - Side column: Your next step (one card, ending "N more of yours on this RFP · Today"), Recent activity (five lines).
- **Not here:** The analysis and Signet's read in full are owned by Decision. Tier, deadline and owner are the header's. The gates count is the "Gates decided" tile's, so the analysis line does not repeat it. The person's queue is Today's: no Next up card ([app-map](app-map.md#journey-c-an-rfp-in-stage-order)).
- **Budget at 1280:** At most five cards in all, the main column no longer than about 1,000 px. One primary (Your next step). No section that restates a header fact.

### Files and checks · `/rfps/[rfp_id]/package`
- **Job:** Show the buyer's files and let a person attest the triage checks.
- **Who, how often:** The triager, once per RFP and again when files change.
- **Primary act:** Confirm checks, until attested and again when files arrive after it; once attested, "Confirm checks again" is a secondary. If a check is open the press says which.
- **Regions, in order:**
  - Files card first: a table of the files, Add files, Read the RFP again.
  - Triage checks card: the triage checks and the attestation, with one word for the state ("Attested").
- **Not here:** Requirements and fields have their own tabs. The count of files is not in the header. Exhibits (TSI's own files) are on Exhibits.
- **Budget at 1280:** Two cards, Files first at every width. One primary (Confirm checks, while it is the act), one secondary (Add files). Read the RFP again lives here and in the Requirements toolbar's More, where a wrong read is noticed (and as the lead's act while a file is not read whole, D-376).

### Requirements · `/rfps/[rfp_id]/requirements`
- **Job:** Scan and triage the extracted requirements, with kind and gate per row.
- **Who, how often:** The triager and the lead, heavily on day one.
- **Primary act:** Open a requirement to review it; its detail opens in the dock (D-105). Add question is the secondary.
- **Regions, in order:**
  - Count line, once, counts only ("341 requirements · 120 to answer · 33 open gates", D-376). The suggestion most open gates carry is in the norm line over the rows; the library's levels are counts in the Library filter.
  - The files, one lead (D-376): the first file that waits on a person, unboxed, its name in the lead role, its one primary (Confirm N rows, or Read the RFP again while it is not read whole), "Records as" under it, and one hairline line per thing still open (types to confirm, words to confirm, rows read once, scanned pages, lost letters). Every other file is one quiet line; a confirmed file is one signed line ("Confirmed by …").
  - Open expert reviews, one hairline line each, when there are any. Closed ones are in More.
  - Toolbar on one row (`ListToolbar`): views (All, Gates; Forms and exhibits, Removed rows and Left off the list once there are some), Type, Gate, Requirement level, Writer, Library, Find, then Add question, "Goes in: N to confirm" while any answer place waits, and More at every width: Read the RFP again, Check library coverage (its button counts the questions not checked yet), the compliance matrix (opens Draft › Compliance matrix, which holds the switch, D-332), closed expert reviews, Goes in when nothing waits, and Select rows on a phone (D-376).
  - Full-bleed table: No., Requirement, then Type, Requirement level and Answer type, each only when the rows differ, then Gate. Type is a column only when three or more rows differ; one or two rows of another type carry it as a tag after their words (D-356). Gate is as wide as its cells: narrow while every gate reads only "Open", so the Requirement column takes the free width. The place most rows go is said once, in the norm line over the rows ("Goes in the buyer's spreadsheet unless the row shows a different place"); our Word response needs no line when it is the usual place. A row that goes somewhere else carries its place ("Our Word response", "Buyer's spreadsheet") as a quiet line under its words in the Requirement cell, not a column; "Goes in" is a toolbar act, not a facet (D-332).
  - The requirement's words take at most 2 lines at every width and 3 on a phone, ending in "…" between words. The whole text stays in the row for a screen reader, in its title, and in the detail a click opens (on touch, a tap).
- **Not here:** Forms and exhibits are on Exhibits and are not a segment while the count is 0.
- **Budget at 1280:** Toolbar on one row with the rail open. No., Requirement and Gate always; Type, Requirement level and Answer type only when they vary. The majority kind and the majority gate are quiet words; only exceptions carry a chip. Labels are mono.

### Fields · `/rfps/[rfp_id]/extraction`
- **Job:** Check the fields Signet read and confirm them.
- **Who, how often:** The triager, once per RFP.
- **Primary act:** Confirm a field, in its own row's dock: a person looks at each value and its source before standing behind it, so there is no batch confirm (the dates and the deadline feed Plan, Today and the checklist). "Fill the missing ones" is the toolbar's one button while any field is missing.
- **Regions, in order:**
  - Count line ("8 of 19 found · 1 confirmed"); the "11 missing" count stays in the tab badge only.
  - Toolbar: Fill the missing ones, while any field is missing.
  - Full-bleed table: Field, Value, Confidence, Status. A row's detail opens in the dock (D-105). The first row is the proposal's executive summary choice (D-265): not an extracted field, so it has no confidence or source and is left out of the count line; its dock sets it.
- **Not here:** The submission deadline is the header's. The files the fields came from are on Files and checks.
- **Budget at 1280:** Four columns. Only confirmed rows are marked; "Not confirmed" is the quiet majority. At 400, Confidence and Status go to a second line under the value.

### Decision · `/rfps/[rfp_id]/decision`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Hold the decision package, Signet's recommendation with its evidence, and the recorded decision.
- **Who, how often:** Nikki and leadership, once per RFP, and again if the package is regenerated.
- **Primary act:** Record the pursue decision. If a reason is required and missing, the press says so. "Generate a new version" is the secondary.
- **Regions, in order:**
  - Side rail first: "Decision: Pursue" with name and date, then "Signet's read" as a flush divider row (value with the dashed "suggested" tag, and confidence; no box), then the "Go/no-go summary" link with no heading (D-363). With no decision yet the rail leads with "Signet's read" and the one form to record it, with no "not recorded" line.
  - Package line: version, date, Show the run, Generate a new version.
  - Cards: Summary, Deadline and SLA, Blockers, Fit and risk (attractiveness, delivery, risk), Contract terms collapsed, Support tier (the assigned tier with who and when, the time from its workflow event as Activity shows it, and "Change the tier"), Missing info.
- **Not here:** The audit trail is a link to Activity filtered to this package. The analysis summary elsewhere is one line that links here ([app-map](app-map.md#journey-c-an-rfp-in-stage-order)). The header shows tier and deadline as values; this page owns the tier act (Support tier card) and the SLA (Deadline and SLA card).
- **Times:** every time on the page says its zone as a name ("Sep 23, 11:47 PM Central time"), through `eventTime`, which reads `momentWords` (D-359, D-394).
- **Budget at 1280:** At most seven cards, each with one band shape (title plus rating word). One primary in the rail, one secondary. The rail sticks while scrolling. "Over the suggestion" is the phrase everywhere.

### Go/no-go summary · `/rfps/[rfp_id]/decision/summary`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Make and share a one-page go/no-go for sales and leadership.
- **Who, how often:** Nikki, once, and again if the decision changes.
- **Primary act:** Make summary. If the decision is not ready the press says what is missing.
- **Regions, in order:**
  - A card at content width with the one-line job and Make summary.
  - The frozen versions already made, each with its link, Word file and CRM note.
- **Not here:** The decision and its evidence are on Decision. The page has its own crumb leaf under Decision.
- **Budget at 1280:** One card, one primary, a list of versions. No sentence that the Decision rail already says.

## Inside an RFP: Plan and Draft

### Plan & assign · `/rfps/[rfp_id]/plan`
- **Job:** Name who owns the response, assign the questions and confirm the project plan.
- **Who, how often:** The lead, once per RFP and when people change.
- **Primary act:** Assign questions, the ink button while some have no writer and no tier, plan or pursue decision waits here (`planPrimary`, D-657). With the team features on it reads "Assign a writer to N questions" (D-302). If there are none to assign the press says so. Nothing fills writers by itself. The act "Assign a deal owner and lead" has this one name everywhere.
- **Regions, in order:**
  - Who works on it: owner, lead and writer as one line with "Assign a deal owner and lead" when unset, three values and a people table once set; changing them is the header's More menu.
  - Project plan: milestones and tasks, "Draft the plan again" ("Replaces the current plan" in its tooltip), Key dates (questions due, then pre-bid meeting, answers posted and award expected when the RFP has them; one found and not confirmed is a dotted suggestion with one "Confirm on Fields" line, D-259) and submission method.
  - Kick-off questions: a count line that opens the form, with the answer fields inline.
  - Proposal gaps and assignments: a table whose Task column keeps its width. Status is a picker, so every row shows it, a task at the usual status in quiet grey and one that differs with its pill; the count line does not say it again ("5 tasks, all late", "3 of 5 done"; D-449 X-33). Below 36rem only the name and More stay in the row, and Due, Owner and Status come under the name, each whole (tables.md › Phone row, D-449 E-36).
  - Milestones (the card was "Timeline", which is Activity's old name).
  - Forms and exhibits: drawn only when forms exist; otherwise one sentence and a link to Exhibits.
- **Not here:** Deadline, client and tier are the header's, and changing the tier is Decision's (Support tier, D-220): no "Confirmed: <tier> tier" line and no "Change the tier" here. Until the plan is confirmed, the "Confirm tier and plan" card confirms both (Export links to it); once confirmed the Project plan card says only "The plan is the plan of record.", or, for whoever may change the tier, only the link "Change the tier on Decision" (D-363) Exhibits are on Submit › Exhibits. Buyer Q&A is the second Plan & assign view (D-251), and the questions deadline here links to it.
- **Budget at 1280:** At most five cards. One primary (Assign questions), one secondary per card. Owner and Status show as values and become selects on press.

### Answers · `/rfps/[rfp_id]/drafting`
- **Job:** Write, assign and check each answer, one question at a time.
- **Who, how often:** Writers, all day for several days.
- **Primary act:** Draft this answer, for the selected question. Draft all is a secondary in the list. If an answer cannot be drafted the press says why.
- **Regions, in order:**
  - Count line ("82 without a draft · 1 flagged"), the filter and a scope select only if it has more than one value.
  - List of requirements grouped by section, with the Draft all button above it as a secondary.
  - Detail: id and kind, the question, one acts row (Assign, Ask the buyer, Comment as quiet links), the draft and its buttons.
- **Not here:** Drafting notes are set from the Document's brief ("Add notes" opens their sheet here); the line under the list shows only once there are notes or changes to review. The cost is in the Draft all tooltip. Owner counts are the header's and Plan's ([app-map](app-map.md#journey-c-an-rfp-in-stage-order)).
- **Budget at 1280:** List header holds a count line, one filter and one button, before row 1. Detail holds one primary and one secondary. No second ink button on screen.

### Document · `/rfps/[rfp_id]/drafting/document`
- **Job:** Settle the answers that need a person, one at a time, then read the whole response as the buyer will see it (D-658).
- **Who, how often:** The writer, many times a day; the lead and reviewers, on each pass.
- **Primary act:** The open answer's own next step: Fill the blank, Read again, Accept, Approve or Draft this answer. In All the page is for reading, and the one act is "Start this answer" on a missing row. Draft all here is the same component as on Answers (one act, Answers owns it), shown as a secondary.
- **Regions, in order:**
  - The filter on its own row: Needs you, All, Approved, each with its count.
  - Toolbar on one row: Writing or As in Word, the File menu, Writer brief (a link that opens a side panel), Draft all (secondary, its cost in the tooltip), Word.
  - The clean line, only while clean answers wait: Review them, and Approve N.
  - Needs you: the open answer's card, with one line for its open comments, then the others one line each, 15 before Show N more. All, Approved and the clean answers: the sheet; a missing answer is one quiet "Start this answer" link, with no "Not drafted yet" repeated.
  - At the foot of All, the mandatory-instruction note.
- **Not here:** The brief (buyer, submit-by, notes, win themes) is Overview's; here it is a link. The drafted count belongs to the stage bar.
- **Budget at 1280:** One dark button. Three strata above the first answer with the clean line, two without it. The sheet marks only drafted rows.

### Proposed changes · `/rfps/[rfp_id]/drafting/changes`
- **Job:** Show every change still waiting on this RFP's answers, from drafting notes, the consistency pass or a Word copy.
- **Who, how often:** The lead, whenever one arrives.
- **Primary act:** Accept or place a change. With nothing waiting the page is one sentence and "Back to Draft" and shows no list.
- **Regions, in order:**
  - Count line.
  - The change rows, each with accept, place and fact acts.
- **Not here:** The answers themselves are on Answers. Changes from a returned Word file are on [Changes from Word](#changes-from-word-rfp--rfpsrfp_idexportchangesimport_id).
- **Budget at 1280:** A list at 76ch. It stays a route of its own (D-251 item 6): Answers has no list of changes, and the drafting-notes link, Overview's consistency check, Ask's changes card and Ask's page act all open it. It redirects to Answers only once Answers can decide a change in place.

### Library used · `/rfps/[rfp_id]/drafting/library`
- **Job:** Audit which library entries this RFP's answers cite and whether they are trusted.
- **Who, how often:** The lead and Nikki, before review.
- **Primary act:** Send for review, for the selected entries. With none selected the press says to select some.
- **Regions, in order:**
  - Count line ("6 cited · 6 unreviewed").
  - Toolbar on one row: Trust, Topic, search, Send for review.
  - Full-bleed table: Entry, Trust, Cited by.
- **Not here:** Trust decisions are Library › To review. Entry text is on the entry.
- **Budget at 1280:** Three columns plus the checkbox. The majority trust state is a quiet word; only other states are chips. Below 36rem Trust drops and its word moves under the title; Cited by stays.

### Facts registry · `/rfps/[rfp_id]/drafting/registry`
- **Job:** Check the registry facts this RFP's answers use and spot conflicts.
- **Who, how often:** Writers and the lead, while drafting.
- **Primary act:** Open the answer that differs ("4.01 differs"). With no conflict there is nothing to press.
- **Regions, in order:**
  - Count line ("23 facts · 1 used here · 1 differs").
  - Toolbar on one row: Proof, Show (used in this RFP), search.
  - Full-bleed table: Fact, Value, Used in, Proof.
- **Not here:** The registry itself is Library › Facts ([app-map](app-map.md#journey-d-library-upkeep)); this page is its view for one RFP.
- **Budget at 1280:** Four columns; at 400 Used in outlasts Source, so the verdict is never dropped.

### Proposal · `/rfps/[rfp_id]/drafting/proposal`
- **Job:** Fill in the cover, letter, contact, executive summary and closing page for the proposal.
- **Who, how often:** The lead, once, near the end of drafting.
- **Primary act:** Save. "Continue to Export" is the secondary, beside it in the side card: the file itself is on Submit › Export (D-251). Continue with unsaved edits saves them first, and the card says so. The page also saves on its own a moment after typing stops, and a link out of the page saves first (D-265).
- **Regions, in order:**
  - Six numbered form cards: Template and look (template, cover, answers, and the two format choices Font and Smallest text size, which reach every Word file Signet makes for the RFP and save at once with Undo, D-575, D-581), Cover (its Type saves at once with Undo too, D-583, and its Short name when the person leaves the field, D-659), Letter, TSI contact, Executive summary, Closing page (D-263). Optional fields say "(optional)". The Executive summary card opens with "Include an executive summary?" (Yes by default) and its page limit, Signet's reading a dashed suggestion until a person confirms it (D-265); with No the card holds only that answer. With Yes the summary box isn't marked optional: left blank, the template's guidance stays in the file, so Still to fill names it. When the RFP asks for no summary of its own, the lead and summary hold Signet's draft from the answers, dashed and marked "suggested" until someone changes them or presses "Confirm words", a quiet link beside "Draft/Redraft from the answers" (a small secondary, charged to whoever presses it) under the summary; once a person has changed either box, even before it saves, the button goes.
  - "What the RFP asks for" (D-269), a flat panel with a left rule at the top of the Letter card and above the lead sentence in the Executive summary card, only when the RFP says something about that part: the asks Signet doesn't see in the saved words, each with what to do; the rest folded to one line ("4 look covered · 1 done in Word"); how it should read as one "Also asks" line; the RFP's own words closed under it. Check now and Edit list are quiet links in its header. Opening the page never spends.
  - A field still to fill looks like any other field ([states.md](../patterns/states.md#still-to-fill)), never the error red; red is only for a save that fails, with `FormError` (D-394).
  - Side card: what is in the proposal, what is still to fill (a count with one jump link past eight; the heading goes when nothing is blank), "To confirm" while the summary is Signet's draft (one advisory line that jumps to the summary box, since the act is Confirm words), "What the RFP asks for" with one link per part that has an ask Signet doesn't see (advisory), then Save and Continue to Export together.
- **Not here:** Every other file that leaves the app is on Submit › Export. The drafted count is the stage bar's.
- **Budget at 1280:** Six cards in the main column, one side card. One primary, one secondary. The side card's "Still to fill" list names each field once as a jump link; at more than eight it becomes a count and one link.

### Compliance matrix · `/rfps/[rfp_id]/drafting/matrix`
- **Job:** Decide whether the response carries a compliance matrix (D-298). Then make each included row say where it is answered and what Comply says.
- **Who, how often:** The lead, on the few RFPs whose buyer asks for one: once to include it, then row by row while drafting.
- **Primary act:** Off: Include a compliance matrix (`matrix_switch`). On: open a row; its panel (a Sheet on a phone) holds Comply, links and notes.
- **Regions, in order:**
  - The switch. Off: one EmptyState, "The response has no compliance matrix. Include it only when the buyer asks for one.", with the button under the sentence at every width. On: "In the response, after 10 Pricing", with Change where it goes · Remove the matrix.
  - Count line ("12 rows · 11 included · 3 have no answer yet").
  - The table: Requirement with its ref inline, Comply, Where answered; the row panel beside it from 48rem.
  - "See what it would show" while off.
- **The way in:** The tab is drawn only while the RFP has a matrix, or while the page is open, so Remove the matrix never closes the page under the person; it goes back to the off state. While off, Draft › Proposal's side card ("No compliance matrix. Include one") and the Requirements toolbar's More (D-376) are the ways in.
- **Ask:** Include and Remove are `matrix_switch` (on true or false, undone by reversal). Each row act has its own Ask act (D-298).
- **Not here:** The mandatory-requirements list and its Excel file are on Submit › Checklist, which holds the matrix's one blocking row. The Word table is built with the response on Submit › Export.
- **Budget at 1280:** One switch line, one count line, one table and its panel. One primary per region.

## Inside an RFP: Review

### To approve · `/rfps/[rfp_id]/review/approve`
- **Job:** Approve drafted answers.
- **Who, how often:** Nikki and approvers, in a review pass.
- **Primary act:** Approve the selected answer. With no draft yet the page is one gated line and a link to Draft, and the detail pane is not drawn.
- **Regions, in order:**
  - Count line and filter.
  - List of answers waiting, then the selected answer with its evidence and the approve form.
- **Not here:** Writing answers is Draft. Expert answers are on Expert questions.
- **Budget at 1280:** List about 320 px beside one detail pane; if nothing is waiting, the page is a count line ("1 of 83 approved") and the sentence, with no list column or filter. One primary.

### Expert questions · `/rfps/[rfp_id]/review`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Track questions sent to an outside expert and record their answers.
- **Who, how often:** Nikki, as experts reply.
- **Primary act:** Record answer. If the reply is empty the press says so. "Ask an expert" sits in the list column, not the tab row.
- **Regions, in order:**
  - Views: Expert questions and Reviewer packets.
  - List with a filter only when more than one state exists.
  - Detail: title with More at its end (Copy subject and body, Change due date, Change expert), one Late mark, due date, expert, then sections Question, Their answer (with Record answer), Statements for the expert to check (D-338), and Dispatch (D-358: the act comes straight after the question; how it was asked follows).
- **Not here:** The packet is the expert's page, `/r/[token]`. Approving the answer is To approve.
- **Budget at 1280:** Detail head is two lines. Four sections. One primary (Record answer, with the shortcut hint), and at most one secondary per section (Edit words, Add a statement, Make a link); the question's own changes are in More (D-358).

### Buyer Q&A · `/rfps/[rfp_id]/qa` (a Plan & assign view)
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Collect the questions to ask the buyer before the questions deadline.
- **Who, how often:** The lead and writers, early and again as questions come up.
- **Primary act:** Save question. If the box is empty the press says so.
- **Regions, in order:**
  - Count line with the questions deadline ("2 questions · deadline Oct 12").
  - Form: the question, scope, Save question, with "Suggest questions from the RFP" as a quiet link.
  - The questions already saved, in the same flow.
- **Not here:** The deadline as a plan fact is Plan's milestones. "Ask the buyer" on an answer links here. Where this page lives is an [open question](app-map.md#open-questions-for-connor).
- **Budget at 1280:** One card at the same width as the other Review tabs. One name, "Q&A", for tab, card and button. One primary.

### Final QA · `/rfps/[rfp_id]/review/final-qa`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Read the whole response once more after every answer is approved, then sign it off.
- **Who, how often:** Nikki, once per RFP.
- **Primary act:** Sign off the final read. While answers are unapproved the page is one plain line with its link and no card; the press explains.
- **Regions, in order:**
  - The gate sentence, left aligned, no box.
  - Once open: the read-through and the sign-off form.
- **Not here:** Approving answers is To approve. The compliance matrix is on Draft › Compliance matrix; the mandatory-requirements list is on the Submit checklist.
- **Budget at 1280:** One line while gated; once open, one read-through and one form. One primary.

## Inside an RFP: Submit and after

### Checklist · `/rfps/[rfp_id]/submission`
- **Job:** Show whether the package is ready, authorize the submission on the record, and capture the receipt.
- **Who, how often:** Nikki, once, and the receipt when the portal confirms.
- **Primary act:** Authorize submission, in its card only. While blockers remain the press names them. The side card's blocker count is a link, not a button.
- **Regions, in order:**
  - Readiness: count line ("13 checks · 9 blocking"), rows that are not met, met rows folded into the count. The Mandatory requirements list ("1 of 84 met · Excel file") sits under its row. An advisory row, "The letter and summary look to cover what the RFP asks for" (D-269), sits among them outside the count and never blocks; it names each missing ask by part and links to Draft › Proposal.
  - Submit checks: their own card, Done as a quiet link per row.
  - Authorize the submission: method as one select, version, conditions, Why, "Records as", button.
  - Receipt.
  - Side card: the blocker count once.
- **Not here:** Files that go out are Export. The compliance matrix is Draft's; this page holds only its one blocking row, which links there. Final QA is on Review.
- **Budget at 1280:** Four cards in the main column (Readiness, Submit checks, Authorize, Receipt) and one side card. One primary on the page. No per-row Blocking chip when most rows block.

### Export · `/rfps/[rfp_id]/export`
- **Job:** Hand over each file the RFP can produce and say how ready the answers are.
- **Who, how often:** Nikki, a few times near submission.
- **Primary act:** Download the file the buyer gets: the branded proposal (D-581). Once it is downloaded, Authorize the submission is the page's one primary; once authorized, or past the due day, It went out is, even with work still open (D-650). After the receipt there is none (`exportPrimary`). While that button takes the person's next step, the header's chip is quiet words here (D-657).
- **Regions, in order:**
  - Count line ("1 of 83 approved · 61 empty cells").
  - For the buyer: only the files the buyer gets (branded proposal, separate files, portal answers, the buyer's workbooks), one line per file with its download.
  - Sending.
  - For the team: the review copy (every answer, approved or not, with sources and checks; never for the buyer) and the working copy to edit and upload back. One name for each, read from `lib/export/copy-names.ts` by this page, the header's Export menu, Ask and Help (D-581).
  - For the CRM.
  - Side card: the one sentence and the caveat in a Tip.
- **Not here:** Every file that leaves the app is here, the branded proposal included (D-251); its look and fields are Draft › Proposal. Exhibits are the view beside this one. Readiness is the Checklist's. Not yet moved: the Word desk on Answers, the Go/no-go Word file and Activity's CSV (the mandatory-requirements Excel file stays on the Checklist, which owns the list).
- **Budget at 1280:** Three cards at most. One primary, one secondary per card. Row descriptions are one line.

### Changes from Word (RFP) · `/rfps/[rfp_id]/export/changes/[import_id]`
- **Job:** Review the edits that came back in a returned Word copy of this RFP.
- **Who, how often:** The lead, after an edited copy returns.
- **Primary act:** Accept or reject each change. A change to an approved answer sends it back to approve, and the press says so.
- **Regions, in order:**
  - File card: name, who and when, counts, "Back to Export".
  - The changes, then "Also in the file".
- **Not here:** Waiting changes from other sources are on Proposed changes. Comments are counted here and read on their threads.
- **Budget at 1280:** One card plus a list at 76ch. Nothing in the file is one sentence in the card.

### Exhibits · `/rfps/[rfp_id]/exhibits` (a Submit view)
- **Job:** Hold TSI's own supporting files, each tied to a requirement.
- **Who, how often:** The lead and writers, as exhibits arrive.
- **Primary act:** Upload files. The library link goes in More.
- **Regions, in order:**
  - Card with a band, icon tile, count, and either the files table or the empty sentence with Upload files inside.
- **Not here:** The buyer's own files are Files and checks. Forms in requirements are counted on Requirements only when there are some.
- **Budget at 1280:** One card. One primary, one More menu. It is a Submit view between Export and Checklist (D-251).

### Debrief · `/rfps/[rfp_id]/submission/debrief`
- **Hidden while team features are off** ([app map](app-map.md#while-team-features-are-off-d-619)).
- **Job:** Record the outcome and what to reuse next time.
- **Who, how often:** Nikki, once, after the buyer decides.
- **Primary act:** Record the outcome. With no receipt on the record the card's one act is "Open the Submit checklist".
- **Regions, in order:**
  - Outcome card at the same width as Submit's column: band with tile, then the sentence and its act inside.
  - Once recorded: the outcome, reasons and debrief marks.
- **Not here:** The receipt is captured on the Checklist.
- **Budget at 1280:** One card. One primary.

### Activity · `/rfps/[rfp_id]/timeline`
- **Job:** Audit every event on this RFP: who, why and where it opens.
- **Who, how often:** Nikki and leadership, when something needs tracing.
- **Primary act:** Filter and read. Export CSV is the secondary.
- **Regions, in order:**
  - Count line ("212 events · 1 AI run failed").
  - Toolbar on one row (`ListToolbar`): Actor, Event, View (AI run detail is its menu item), Find, Export CSV.
  - Full-bleed table of events, grouped by day.
- **Not here:** Overview shows five lines of this. "What the AI did" is the count line's exception, not a disclosure line.
- **Budget at 1280:** One count line and one toolbar row before the first event. Five columns at most; Time never clips.

## Settings and the rest

### Settings: Workspace · `/settings`
- **Job:** Show who the workspace is, how sign-in and roles work, and the settings that are each person's own.
- **Who, how often:** A super admin, rarely; anyone, for their own password, time zone and notes.
- **Primary act:** None. A super admin invites someone from Sign-in; each person changes their own password, time zone and notes. The press on a switch that needs a super admin says so.
- **Regions, in order:**
  - Tab row, title row with "Sign-in is off" or who is signed in.
  - Organization; Sign-in (counts by role, invites waiting, "Invite someone"); Your password; Roles; Admin edits. Where a switch is off the line reads "Off. Whoever runs the server turns this on." and then what that means.
  - Time zone: yours (the select stops at 16rem) and the team's, which asks first (D-255).
  - Your notes for Signet, and everyone's.
- **Not here:** The people are on People. Policy values are Settings › Policy. Display (row density) is in the rail footer, beside the theme menu (⌘⇧D). It was called Team until D-251, so "People" means only the directory.
- **Budget at 1280:** Reading width 864. One explanation line per card, only while guidance is on. Rows are one pattern (label and help left, control right).

### Settings: People · `/settings/people`
- **Job:** Same job as People, reached from Settings.
- **Who, how often:** A super admin, rarely.
- **Primary act:** Add a person.
- **Regions, in order:** As [People](#people--people).
- **Not here:** Everything else on Team is on [Settings: Team](#settings-team--settings). One of the two routes goes ([open](app-map.md#open-questions-for-connor)).
- **Budget at 1280:** As People.

### Policy · `/policy`
- **Job:** Show every policy threshold, who must approve it and where it is used.
- **Who, how often:** A super admin and approvers, rarely.
- **Primary act:** Approve a value, for the approver. If the person is not the approver, the press names who is.
- **Regions, in order:**
  - Settings tab row, title row: "66 values · 62 pending approval" with pending as a toolbar filter.
  - Toolbar on one row: Group, Approver, search.
  - Full-bleed table grouped by 11 group rows: Setting, Value, Approver, Used on. The setting is a plain name that says what it decides, with one line under it saying what moves when the value moves; a threshold reads Strict, Standard or Loose with its percent; Used on links the pages that have one (D-255).
  - An open row: a list's members, the approver, and for a super admin a Details disclosure with the raw number, how it was set and where it is kept.
- **Not here:** Spend allowances are set here (Spend) and shown as meters on System. The Approver column shows who must approve; approved rows say "Approved by …". Approving or changing a Retention value warns first what the nightly cleanup would delete, and how many (D-255).
- **Budget at 1280:** Four columns. A name and one effect line per row. The page opens on the values a person came for: the group holding the first pending value is open (or the largest group when nothing is pending), not the first by order; the open set is kept in the URL, and "Expand all" sits at the toolbar's end. A filter, Find or the pending link opens what it names. A chevron only on rows that expand. (2026-10-19 check-in L-1; the table follows this in its next change.)

### Settings: CRM · `/settings/crm`
- **Job:** Keep Signet's RFPs in step with the CRM: sync from it, write Signet's bid-work facts back to it, and import its RFP export.
- **Who, how often:** A super admin, now and then.
- **Primary act:** Choose the CRM export. If no file is chosen the press says so. Turning on writing to the CRM asks first (D-255).
- **Regions, in order:**
  - Sync with the CRM; Write to the CRM; Import from the CRM (the sentence, the button, and the list of what happens); Last import.
- **Not here:** Sending a file to the CRM is Submit › Export.
- **Budget at 1280:** One card at 864 wide. One primary.

### Settings: Agents · `/settings/agents`
- **Job:** Let a super admin connect an agent and make a limited key for it.
- **Who, how often:** A super admin, rarely.
- **Primary act:** Make key. If a field is missing the press names it.
- **Regions, in order:**
  - Connect an agent, with the command as wrapped text or a Copy button.
  - New key: three fields, one sentence on what the agent may do, Make key.
  - Agent keys, with the empty sentence and "Make key" inside.
  - Routines, drawn once a live key exists. Read-only, with "A super admin changes these.", for anyone else (D-255).
- **Not here:** Spend and providers are System. People's sign-in is Team.
- **Budget at 1280:** Four cards at the Settings width. One primary.

### Settings: System · `/settings/system`
- **Job:** Read and change system configuration and health in one place.
- **Who, how often:** A super admin, rarely.
- **Primary act:** None; open a row. The page's controls live inside the rows.
- **Regions, in order:**
  - Title row with the spend meter, once.
  - Models and spend, Features, Health: three groups of collapsed rows, summaries under the label at narrow widths.
  - Features › Ask shows everyone what Ask may do; its trace and flagged answers are a super admin's (D-255).
  - Review: links to Activity, Flagged answers and the label pages with their counts.
- **Not here:** Spend is not repeated in a row. People and policy are their own pages.
- **Budget at 1280:** Three groups, each a card; a summary per row, no engine ids in a closed row.

### System: Activity · `/settings/system/activity`
- **Job:** Show the cross-RFP activity record to a super admin.
- **Who, how often:** A super admin, rarely.
- **Primary act:** Filter and read. For anyone else the card is one sentence and "Back to System".
- **Regions, in order:**
  - Crumb "Settings › System › Activity", the System tab lit.
  - The record, or the refusal card.
- **Not here:** One RFP's events are on that RFP's Activity.
- **Budget at 1280:** One toolbar row and one table; or one card.

### System: Flagged answers · `/settings/system/ask-flags`
- **Job:** Review answers people flagged as wrong.
- **Who, how often:** A super admin, when a flag arrives.
- **Primary act:** Open a flagged answer. When none, the card's act is a link to where a person flags one.
- **Regions, in order:**
  - Crumb "Settings › System › Flagged answers".
  - The flags, or a banded card with the empty sentence and its link inside.
- **Not here:** Flagging itself is done under an answer.
- **Budget at 1280:** One card or one list. No sentence with nothing to press.

### System: Label checks · `/settings/system/labels`
- **Job:** Label the two samples behind the accuracy check: Jev's reads and claim-check pairs.
- **Who, how often:** A super admin, occasionally.
- **Primary act:** Label the next read, then the next pair. When both are done, "Open Check accuracy" inside the last card.
- **Regions, in order:**
  - Crumb "Settings › System › Label checks".
  - Two cards, Reads and Claim checks, each with its progress meter in the band and the item or the empty sentence in the body. Y N C S U belong to the first card with something to label.
- **Not here:** Accuracy results are System › Check accuracy. `/settings/system/cases` redirects here (Label reads, #reads).
- **Budget at 1280:** Two cards. One primary each.

### Expert packet · `/r/[token]`
- **Job:** Let one outside expert read one proposed answer with its sources and record what they think.
- **Who, how often:** One expert, once per link, usually from a phone.
- **Primary act:** Send reply. If the reply is empty the press says so beside the button.
- **Regions, in order:**
  - Headline: who asked them to check what, the RFP and due date.
  - One body-size instruction sentence; privacy and "link closes" as a short list or footer.
  - The buyer's question, then "Our checks flagged" with a word on each chip.
  - The proposed answer with numbered sources.
  - The reply form.
- **Not here:** Nothing about the RFP beyond this question. Recording the answer is Nikki's, on Review › Expert questions ([app-map](app-map.md#journey-e-the-expert)).
- **Blocked claims (D-253):** while our checks block a claim in the answer, the packet offers no "Approve as written"; one line says the answer has a statement that TSI's records do not support, and names the person who sent the link as the one who fixes it in Signet, and "Tell us what to change" opens the other outcomes, with no approve outcome: "Say what to change", "We can't support or deliver this" and another subject area. A contradicted claim keeps Approve, which then says "The statement is correct". Still to do: mark the flagged claims where they sit in the answer, with "Records as" above the buttons.
- **Budget at 1280:** One column in reading width. One primary. Every control has a 44 by 44 hit area (rule 11).

### Feedback · `/feedback`
- **Job:** Show a person what they sent and what came back; for whoever answers feedback, everyone's notes and the answer form.
- **Who, how often:** Anyone after sending a note, now and then; the answerer (a super admin) weekly.
- **Primary act:** None for the sender (the act is the top bar's Feedback button). For the answerer, Answer on a note.
- **Regions, in order:**
  - Crumb: the Feedback button's icon and "Feedback". Title "Feedback", facts line with what the view counts ("2 sent by you").
  - Mine and Everyone's (the answerer only) as underline tabs: they change whose notes the page is about.
  - Notes as cards, newest first: kind or sender, state, sent time, where it was sent from (a link), the note and any answer.
  - Empty: one sentence and a "Send feedback" button that opens the same dialog as the top bar, at body measure.
- **Not here:** Not a rail place; it is reached from the top bar's Feedback button and the notes' replies ([app-map](app-map.md#journey-a-the-day)). Ask's flagged answers are System › Flagged answers.
- **Budget at 1280:** Reading width 864. One count line. One button per note at most.

### Help · `/help`
- **Job:** Answer "How do I…" for the reader's role, and list what is new in Signet.
- **Who, how often:** Anyone, when stuck or after a change goes live; the writing team now and then.
- **Primary act:** Search the questions. Show me on a question opens its page (or its tour card).
- **Regions, in order:**
  - Crumb "Help" (its place icon, the rail footer's, is still to add: X-31). Title "Help".
  - How do I… and What is new as underline tabs (`?view=new`).
  - How do I…: one search field, the section list, then the questions for the reader's role, each with its answer, its steps and Show me.
  - What is new: one line a change, newest first, each with its day, the page it names and a link to its help topic.
- **Not here:** The help text and the What is new list are this page's (`src/lib/tour/help.ts`, `src/lib/tour/whats-new.ts`); the person menu, ⌘K and Ask's `app_help` point here or read the same lists, never a copy ([app-map](app-map.md#journey-a-the-day)).
- **Budget at 1280:** Reading width. One search field. One Show me per question.

### Welcome · `/welcome/[token]`
- **Job:** Let a person who was invited set their password and arrive in the app.
- **Who, how often:** A new person, once.
- **Primary act:** Set password and continue. If a field is missing the press names it.
- **Regions, in order:**
  - Sign-in frame with "Welcome, <first name>" and one lede sentence.
  - The password form and its one button.
- **Not here:** Everything else; an incomplete or used link is one sentence and what to do.
- **Budget at 1280:** The sign-in frame only. One primary.

### Sign-in · `/sign-in`
- **Job:** Get a person into the app, or set up the first super admin.
- **Who, how often:** Everyone, at the start of a session.
- **Primary act:** Sign in. If email or password is missing the press names it.
- **Regions, in order:**
  - Sign-in frame, "Signet | tsi".
  - Email and password, the button, and the footer line about asking a super admin.
- **Not here:** Inviting people is Settings. With sign-in off there is nothing to do here.
- **Budget at 1280:** The frame only. One primary. This is the one page where the brand mark is the whole header.
