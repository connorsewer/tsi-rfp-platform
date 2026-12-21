# Signet

The app's name since D-227 (it was TSI RFX).

The words the app, its people and its agents use for a bid's life, from a notice in Intake to the debrief. Use them in code, tests, tickets and copy. A PR that adds or renames a concept updates this file. Decisions live in `docs/DECISIONS.md`.

## Bids

**RFP**:
One request a buyer issued, with its files, questions and dates. The app uses the word for RFIs and RFQs too.
_Avoid_: opportunity, bid (for the record itself)

**Client short name**:
What the team calls the buyer for short ("FAU" for Florida Atlantic University). Set at intake or in the RFP's details. Drafts use it now and then where "the client" or "your" would repeat in a paragraph; until someone sets it, they use the issuer's name.
_Avoid_: acronym, nickname

**Background file**:
A file added to an RFP that is not part of the buyer's request: an earlier round, a buyer report, a past bid, a contract. It is never read for requirements or fields, never retyped by the inventory and never checked as an addendum. Ask can read and cite it. Files shows it as Background with its kind ("Earlier round · 2023"). A file that is part of the request is a Part of this RFP file.
_Avoid_: context file, reference file (the stored version is still "reference")

**Where a heading goes**:
Where one of the RFP's headings goes in the Word response: In the table of contents (Word's Heading 1-3), In the response only (TSI Heading 1-3, which the templates' table of contents leaves out), or Not included (it still organizes Requirements and Draft; its questions go under the heading above). Until a writer sets it, the buyer's own context (About the buyer, Background, Instructions, Evaluation, Terms) is not included and the rest go in the table of contents (D-261). The app never says "print" for this (D-305): a reader can take it as printing on paper. Requirements says "In the proposal"; nothing else uses that phrase (the Proposal page's side card says "This file").
_Avoid_: TOC (in the UI), hidden heading, print, printed

**Place (where an answer goes)**:
Where a question's answer goes: our Word response, the buyer's spreadsheet, Word then the buyer's spreadsheet, the buyer's form, or the buyer's portal. Set on a heading for the questions under it, or on one question. Until a writer confirms or changes it, it is the app's suggestion (D-243). Requirements says "Goes in".
_Avoid_: destination, output, doc type (in the UI)

**Intake**:
Where notices land before anyone decides they are an RFP: the mailbox, the portal watch and uploads.
_Avoid_: inbox, triage queue

**Stage**:
One of Triage, Plan & assign, Draft, Review, Submit and Debrief. An RFP is in exactly one.
_Avoid_: phase, status

**Overview**:
An RFP's first view, left of its stages: what the opportunity is, where TSI stands, the numbers people quote, how far along it is, the system's analysis (labeled as the system's), and what's next. A reading of the record; nothing on it acts. Someone with nothing to do in the current stage lands here, and so does everyone on a closed RFP.
_Avoid_: dashboard, summary page

**Closed RFP**:
An RFP that was submitted and settled, or passed on. Its work can be read but not changed, except to reopen it, debrief it, record its outcome, or make and share its go/no-go summary.

**Lite**:
How a person can choose to see RFPs (D-516): five tabs, Start, Plan, Draft, Sign-off and Send, with Go or no-go at the end, over the same pages as Full. Each person chooses in Settings; it changes nothing anyone else sees.
_Avoid_: Light, simple mode

**Full**:
The default way to see an RFP: every stage and its views on the stage bar. The other choice is Lite.

**Go/no-go summary**:
One page for sales and executives on whether to bid: the decision or the system's suggestion first, then fit, value, risks, effort and what's open, each line with its page. Each version is frozen when made; a link, a Word file or a CRM note carries one version.
_Avoid_: brief, report, executive summary

**Practice RFP**:
An RFP for learning the app. Numbers across RFPs and outside agents leave it out (D-132). Ask works on it (D-181).

**Forms**:
The RFP's own documents, returned as they are.

**Exhibits**:
Information TSI provides with the response.
_Avoid_: attachments, appendices (for what TSI provides)

**Requirement**:
Something the RFP says the response must do or include, in the RFP's own words.

**Question**:
One thing the RFP asks TSI to answer. It has one answer.

**Passage**:
One piece of an RFP file, cut by the app, never by a model: a heading, a list item, a paragraph, a table row, or page furniture (page numbers, running heads). It keeps the file's words, the buyer's number as printed ("1.1.1", "A", "Q12"), and where it sits. Every character of a file is in exactly one passage.
_Avoid_: chunk (the page text extraction reads today); "passage" of a library entry (the slices retrieval matches, D-084) is a different thing

**Scanned page**:
A page of an RFP file that is a picture of a page, with no text or none worth trusting. The app reads its words off the picture, in the background, and says so: "read from a scan", with how clearly ("read clearly (94%)", "some doubt (78%)", "doubtful (61%)", the number always after the words). Words the reader doubted and every number on a scanned page are highlighted, and a person checks the words against the page ("Confirm words") before the question is drafted from. A page that gave no words is named with its number and a clearer copy is asked for; nothing is made up for it.
_Avoid_: OCR (the engine's name, never the product's word); "sure" (the reader's number is a guess about itself)

**Coverage**:
Whether a file's passages hold every character the reader took from it, with every page read. A read that falls short is not done. The requirements read has its own count: every passage of a file is a row's, page furniture, or "not read yet", and the read isn't done while any is left (D-195).

**Confirm type**:
A requirement the two independent reads of the RFP disagree on: one read it as a question, the other as an instruction or boilerplate. It stays a question until a person saves it or marks its type, in its detail on Requirements (D-195, D-196). A row read as boilerplate whose words tell the bidder what to do carries the same mark and stays boilerplate until a person picks its type (D-208).

**Type, Requirement level, Answer type, No.**:
The Requirements fields (D-305, Connor): a row's Type (Question to answer, Instruction, Lead-in, Boilerplate, Heading 1-4), its Requirement level (Mandatory, Scored, Requested, Informational, Unknown), its Answer type (narrative, table, file and so on) and its No. (the number the RFP gives it). The code keeps `kind`, `mandatory_level`, `response_type` and `source_label`.
_Avoid_: Kind, How required, Required?, Response, Label (in the UI)

**Lead**:
An answer's first line set a little larger, in Word's TSI Lead style. Picked from the editor's Style menu, below Heading 3 (D-278, D-334). Different from a Lead-in.

**Lead-in**:
The RFP's own words between a heading and the first question under it, shown read only above that question in Draft and on an expert's link, labelled "From the RFP". Never answered, drafted from or exported (D-208). A row marked with the Lead-in kind ("The Contractor shall:") is different: it goes into the response word for word, once, above the bullets it introduces, and still is never answered or on the compliance matrix (D-221).
_Avoid_: context, preamble

**Confirmed by**:
A person's word that a file's requirements list matches the RFP, given on Requirements with the file's pages beside the list, once the file is read whole and every kind is settled. A new read of the file asks for a fresh confirm. Draft waits for it (D-196).

**Document**:
The answers of an RFP read as one proposal, in order under the RFP's headings, on Draft › Document. Writers land there. "As in Word" shows it in the brand's face.
_Avoid_: draft (for the page)

**Section**:
One top-level heading of the Document and the answers under it. A writer marks a section ready; a reviewer reads it once and returns it or lets it stand.

**Brief**:
What a writer sees at the top of the Document's outline: the questions that are theirs, what is due and what is waiting on them.

## People

**Workspace**:
Settings › Workspace (D-251; it was Team): the organization, sign-in, roles, the admin-edit switch and time zone. "People" means only the directory of the people at TSI who answer questions.

**Super admin**, **writer**, **viewer**:
The three roles. A viewer reads; a writer works on RFPs; a super admin also runs the team and the settings.

**Operator**:
The capability, named on the server, for the platform's own controls: AI models and provider keys, backups, the page script policy, CRM write-back, agent key lanes and wake addresses (D-183). Held by a signed-in super admin on `OPERATOR_EMAILS`, or by every super admin while that is unset (`operator()` in `src/lib/shell/me.ts`, `src/lib/shell/operator.ts`). Ask never takes these acts.

**Expert**:
A person at TSI who answers a question in their area, often through their expert link: one link per person, across RFPs, that lists everything routed to them RFP by RFP (D-212, D-273).
_Avoid_: SME (on screen)

**Document review**:
A file, or one heading's section, sent whole to an expert (D-270). It shows on their expert link as one page in the document's order, with gates to confirm and questions to answer, or, for someone asked only to confirm, one "Can TSI meet everything in this section?". The sender closes the review when they're done. Experts never see the word "gate".

**Verdict (an expert's)**:
On a gate, what one expert asked says for themselves: "We meet this" or "We can't as written" (D-271). A gate passes on its own only when every expert asked says "We meet this"; any "can't" leaves it open for the person who sent it. Not the gate's disposition, which a person records, and not a library verdict (D-071).
_Avoid_: approval, sign-off, "expert decided"

**Feedback**:
A note a person sends the team about Signet itself: something broken (a bug) or something they'd like (an idea), with the page they were on and a picture of it. Read and answered on My feedback (D-239).
_Avoid_: ticket, issue, bug report (on screen)

**Check cycle**:
How often a Library entry or fact is checked: every month, 3 months, 6 months, year or 2 years, or Never for something that does not change (D-554, D-576). The page calls it Cycle; the next date is Next check.
_Avoid_: cadence, review interval (on screen)

**Deal owner**:
The salesperson who sourced or owns the deal an RFP is tied to, as the CRM names them (`opportunity_owner_id`). Set in Who works on it with the RFP lead and the writer.
_Avoid_: owner, opportunity owner (on an RFP)

**Writer**:
The person who writes the response. On an RFP, the writer Nikki picks in Who works on it (questions no expert owns go to them); on a question, who writes its answer (stored as the question's owner, `proposed_domain_owner_id`). On an instruction the same person is "Who confirms we can comply" (D-205, D-268).
_Avoid_: owner (for a question)

**Owner**:
The person a library entry, fact or subject area belongs to: who keeps it true. Not an RFP's (that is the deal owner) and not a question's (that is its writer).

## Work

**Today**:
Each person's list of acts waiting on them. It holds acts, not alerts.

**Late**:
A due date that has gone by: an RFP's deadline, a task, a milestone or an expert question. Said one way, with the time: "Late 7 days", "Late 1 day", "Late today" (D-332). Before the due time on the day itself it is "Due today". Late is never "due soon". Past an RFP's deadline its open expert questions are not late: they no longer stop any work.
_Avoid_: overdue, past due, "deadline was", "N days late"

**Act**:
One thing a person does that the record keeps: who, what and why.

**Always-human act**:
An act only a person may take, on DESIGN.md's form with their rationale. The list is in [AGENTS.md rule 12](../AGENTS.md).

**Library**:
TSI's reusable answers and passages, shared across RFPs, each with a trust status.
_Avoid_: content library, knowledge base

**Sent before**:
An unreviewed library entry that TSI sent to buyers with the same words in 2 or more bids in the last 12 months, with no flag from the checks (D-378). It is evidence for the person who confirms the entry, never an approval: the trust status does not change, and drafting ranks it below an approved entry and above other unreviewed ones. Numbers, claims, certifications and contract terms still go to an expert. Its tip reads "Sent to buyers in 2 or more bids in the last 12 months."
_Avoid_: verified, proven, trusted (for this label)

**To review**:
The Library's review queue and its one count: every entry in review or stale, then every usable answer nobody has reviewed yet ("76 to review"). Today's top-100 row, the To review tab, the To review page and Entries' count line show the same number (`libraryReviewProgress`). Entries' count line breaks the library down by trust state in the same words: approved, in review, unreviewed, stale.
_Avoid_: waiting (for a library count), pending, in the queue

**Not drafted**:
The answers still to write, said one way on every page that counts them: "82 not drafted" (`notDrafted`). The stage bar says how many are drafted; no other page says "x of y" for it. That short form is for count lines (Draft's list, Document, Proposal, Export). An empty state that must stand alone as a sentence says "82 questions are not drafted yet." (Final QA's gate).
_Avoid_: not written, without a draft, still open, still need a draft

**Checks**:
A stage's checks are what a person confirms before the stage's gate: Triage checks (the attestation), Draft checks, Review checks and Submit checks (the instructions read and the package on hand). The submission checklist's rows are items that are met or not ("1 of 14 met"), not checks. An answer's claim checks are the AI's reads of its claims, named "claim checks" in full.
_Avoid_: "checks" alone for checklist rows

**Saved view**:
On Entries, a named set of filters and sort, built in or saved by a super admin, optionally for one person (D-264). The View menu holds them; "Show as" picks list or table; Activity's Show menu picks what each event shows.
_Avoid_: view (for display options)

**In review**:
The trust state of an entry sent back for another look (`review_needed`), counted as "3 in review". Every entry in review is also to review.
_Avoid_: waiting, sent back (as a count)
**Cleanup list**:
One person's share of the library cleanup: the entries whose open cleanup flags they work, in Nikki's order, so each entry is on exactly one list ("Joana 412"). A flag a person settled (a reference marked one client, a version kept apart) takes the entry off the list. A filter on Entries ("Cleanup for"), not an owner: an entry's owner stays its subject-area owner. The split is `src/lib/library/cleanup-lists.ts`.
_Avoid_: cleanup owner, assigned to (for a cleanup list)

**Used**:
How many times a library entry has gone out to a buyer: Responsive's count up to July 2026, plus each bid sent since (an RFP sent from Signet that cited it in an approved answer, or an added proposal that repeats it), each bid once. Shown as "61 times (58 in Responsive, 3 bids sent since July)". Every Most used sort and count reads this one number (D-256, `src/lib/library/used.ts`). A draft that only looked at an entry is not a use.
_Avoid_: usage count (for the Responsive figure alone), used in this tool

**Fact**:
One checked statement about TSI in the facts registry, such as a headcount. Answers cite facts. A librarian approves them.

**Fact section**:
A heading on Library › Facts that the team makes, such as Headcount, with the facts put under it. A fact is in one section or none (Other facts). Certifications keep their own group. A section named for a company (TSI Canada) is only a heading; it does not change that company's value for a fact.
_Avoid_: group, category, section (alone, outside Facts: a section is a Document heading)

**Scoped fact value**:
A fact's value kept for one RFP or one line of business, which outranks the registry's value there and nowhere else. An RFP's value outranks its line of business's.

**Fact request**:
A writer's ask to change a fact they don't own, waiting on its owner. The owner applies it or dismisses it.

**Company-wide**:
A library entry's line of business when it is about TSI as a company rather than one line, such as company info, security, compliance, references, training and bios. Stored as `OTHER`; an RFP with that value still reads "Other".
_Avoid_: Other, for library entries

**Variant**:
A library entry's sibling for one line of business, made from an accepted change when the writer chose "New variant".

**Proposed change**:
A change that waits for a person to accept it, shown as a redline. It can come from Word, the drafting notes, the consistency pass or Ask.
_Avoid_: suggestion, edit request

**Comment**:
A short thread on some words of an answer, or on the whole answer, that stays beside it until a person resolves it. Its words are never a source. A comment carries the conversation; a proposed change carries new words.
_Avoid_: note (a note is the app's own read of the words), annotation

**Resolve**:
What a person does to a comment thread when it is settled. It says nothing about the answer's words, and only a person does it.

**CRM**:
TSI's sales system. The app reads it, and writes only its own fields after a person's first write.
_Avoid_: Zoho (on screen)

## Ask

**Ask**:
The conversation in the app that can do what the person can, except the acts on the line (D-181).
_Avoid_: assistant, copilot, chatbot, agent (for Ask itself)

**Turn**:
One message from a person and everything Ask does until it answers.

**Conversation**:
One person's turns with Ask about one RFP, Across RFPs or the Library. It stays private until shared.
_Avoid_: chat, thread (a thread is a conversation branched from another)

**Class**:
What an act needs before it happens: *do* (it just happens, with Undo), *show* (a proposed change to accept), *confirm* (an always-human act on a card the person presses), *line* (only on the page).

**The line**:
The acts Ask never takes: submitting, anything sent to a buyer, access and keys, ways out of the app, policy and AI spend, permanent deletes.

**Confirm card**:
The always-human form, drawn in a conversation. It holds Ask's evidence, the person's own rationale and a button with their name above it.

**Press**:
A person taking the act on a card. Only a press makes a show or confirm act happen.

**Via Ask**:
How the record marks an act a person took through Ask.

**Marked conversation**:
A conversation that has read text nobody at TSI wrote. It stays marked and never offers memory.

**Interrupted turn**:
A turn whose process was replaced by an update mid-answer. It shows "Interrupted by an update" with the steps that finished, and never resumes on its own; Continue is a new turn.

**View**:
What a page shows one person, as data, read through the page's own loader. Ask reads pages only through views, and every page has one or a reason it doesn't.

**Card**:
A show act waiting for a press, made on the server with its input, its preview, the versions it read and a seal. A changed card is stale; a card whose versions moved is refused.

**Allowance**:
What one person may spend on AI in a week: $20 for writers and super admins, $5 for viewers (D-182).
_Avoid_: budget, quota

**Pool**:
The provider's weekly hard stop for everyone, with a quarter held for the app's own work (D-182).
_Avoid_: ceiling (for a person's share)

**Artifact**:
A typed thing Ask made for an RFP (a brief, matrix, chart, checklist or draft), cited and kept current.

**Task**:
Work Ask keeps doing after the person leaves, from a plan they started.

**Routine**:
A task that runs on a schedule, from one of the approved playbooks.

**Memory**:
What Ask keeps between conversations, in three scopes: yours, this RFP's notes for every answer, and TSI's facts. It is offered, never saved silently.
