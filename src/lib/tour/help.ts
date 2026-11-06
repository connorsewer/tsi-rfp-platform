/**
 * D-134. "How do I…" in ⌘K. Short, true answers to what people ask in their first weeks, each
 * with a place to go. The palette matches them word by word as the person types (no model); when
 * nothing matches, Enter on "Ask" sends the question to AI-TASK-030, which may only answer from
 * these topics and the tour's own words (lib/tour/help-answer.ts).
 *
 * D-272: each topic also carries its steps as data (`ways`) and who it's for, and is the one source
 * of where things are: Ask reads it with `app_help`, and `labels.test.ts` holds every control a way
 * presses to a name the app still shows, and every page Ask reads to a topic that starts on it.
 */
import type { Role } from "@/lib/auth/accounts";
import type { HowWay, Press } from "./how";

export interface HelpTopic {
  id: string;
  /** Read as "How do I …?" */
  q: string;
  /** Other words people use for it. */
  words: string;
  /** The answer, naming every control its ways press. */
  a: string;
  /** Where it's done, or the tour card that shows it. */
  href: string;
  /** D-272: where it starts and what is pressed, by the names the controls show. */
  ways: HowWay[];
  /** D-272: the least role that can do it. */
  who: Role;
  /** D-272: the least role that sees its control without doing anything first. */
  shown: Role;
}

/** A tour card, through Today, which picks the RFP to walk (D-173). */
const card = (chapter: string, step = 0) => `/today?tour=start&chapter=${chapter}${step ? `&step=${step}` : ""}`;

const button = (name: string): Press => ({ kind: "button", name });
const menu = (name: string): Press => ({ kind: "menu", name });
const item = (name: string): Press => ({ kind: "item", name });
const tab = (name: string): Press => ({ kind: "tab", name });
const link = (name: string): Press => ({ kind: "link", name });
const field = (name: string): Press => ({ kind: "field", name });
const filter = (name: string): Press => ({ kind: "filter", name });
const key = (name: string): Press => ({ kind: "key", name });
const way = (start: string, ...press: Press[]): HowWay => ({ start, press });

const RFP = "/rfps/[rfp_id]";
const anyone = { who: "viewer", shown: "viewer" } as const;
const writers = { who: "writer", shown: "writer" } as const;
const admins = { who: "super_admin", shown: "super_admin" } as const;

export const HELP_TOPICS: HelpTopic[] = [
  // Every day
  { id: "today", q: "see what needs me", words: "todo work queue my tasks inbox start day", a: "Today lists everything waiting on you across every RFP, soonest first. Choose one, act on it right there, and the next comes up.", href: "/today", ways: [way("/today")], ...anyone },
  { id: "today-waiting", q: "see what others owe on my bids", words: "waiting done today recorded owed others blocked filter mine", a: "On Today, Needs me lists work for you to do, Waiting is what other people owe on your bids, and Done today keeps what you recorded.", href: card("today", 1), ways: [way("/today", tab("Waiting")), way("/today", tab("Done today"))], ...anyone },
  { id: "how-it-works", q: "understand how everything fits together", words: "overview process flow guide map stages explain learn new", a: "Open How the app works from the Account menu (your name at the bottom of the rail) or ⌘K. It lays out each stage, who does it, where, and what moves it on.", href: "/today?guide=1", ways: [way("/today", menu("Account menu"), item("How the app works"))], ...anyone },
  { id: "tour", q: "take the tour", words: "tour walkthrough learn guide onboarding chapter cards", a: "Choose Take the tour from the Account menu (your name at the bottom of the rail). It picks up where you left off.", href: card("basics"), ways: [way("/today", menu("Account menu"), item("Take the tour"))], ...anyone },
  { id: "search", q: "search everything", words: "search find jump anywhere palette command shortcut cmd k ctrl", a: "Press ⌘K (Ctrl+K on Windows) on any page to find an RFP, a question or an answer, jump to any page, or ask how to do something.", href: card("basics", 8), ways: [way("/today", key("⌘K"))], ...anyone },
  { id: "help", q: "find help", words: "help guide topics how do i manual instructions find learn", a: "Help, at the bottom of the rail or in the Account menu, lists every How do I topic for your role, by page, with a search box. Show me opens the page.", href: "/help", ways: [way("/today", link("Help")), way("/today", menu("Account menu"), item("Help"))], ...anyone },
  { id: "whats-new", q: "see what is new in Signet", words: "new changed change changes update updates release latest week recent what changed", a: "On Help, What is new lists each change since Oct 19, newest first. A dot on Help means something is new since you last looked.", href: "/help?view=new", ways: [way("/help", tab("What is new"))], ...anyone },
  { id: "keys", q: "use the keyboard", words: "shortcuts keys hotkeys keyboard", a: "Press ? on any page for the keys that work there. ⌘K searches and jumps anywhere.", href: "/today", ways: [way("/today", key("?")), way("/today", key("⌘K"))], ...anyone },
  { id: "undo", q: "undo something", words: "undo mistake take back revert", a: "Acts on Today and approvals wait a few seconds before they are final. Press ⌘Z or Undo while they do.", href: "/today", ways: [way("/today", button("Undo")), way("/today", key("⌘Z"))], ...writers },
  { id: "feedback", q: "report a problem or send an idea", words: "feedback bug problem broken idea suggestion report wrong", a: "Press Send feedback at the top of any page, say what happened, and add a picture if it helps. My feedback shows what you sent and the team's replies.", href: "/feedback", ways: [way("/today", button("Send feedback")), way("/feedback")], ...anyone },

  // An RFP
  { id: "add-rfp", q: "add a new RFP", words: "create new bid opportunity start import upload package email", a: "On RFPs, press Add RFP (or N). Forwarded RFP emails and portal notices land in Intake, where the Outcome Convert to an RFP makes one.", href: "/rfps", ways: [way("/rfps", button("Add RFP")), way("/intake/[intake_event_id]", field("Outcome"), item("Convert to an RFP"))], ...writers },
  { id: "intake", q: "deal with an email in Intake", words: "mailbox forwarded notice classify route park convert close", a: "Open the item in Intake. The AI suggests an Outcome; choose Convert to an RFP, Add to an existing RFP, Route to an owner or Keep for later, then press the button it names: Create the RFP, Add to the RFP or Record outcome.", href: card("intake", 2), ways: [way("/intake/[intake_event_id]", field("Outcome"), item("Convert to an RFP"), button("Create the RFP")), way("/intake/[intake_event_id]", field("Outcome"), item("Add to an existing RFP"), button("Add to the RFP")), way("/intake/[intake_event_id]", field("Outcome"), item("Route to an owner"), button("Record outcome")), way("/intake/[intake_event_id]", field("Outcome"), item("Keep for later"), button("Record outcome"))], ...writers },
  { id: "intake-new", q: "record an RFP that came some other way", words: "new intake by hand manual record arrived phone paper import emails mailbox", a: "On Intake, New intake (or N) records one by hand, and Import emails… brings in saved email files. Each gets the same read.", href: card("intake", 4), ways: [way("/intake", button("New intake")), way("/intake", button("Import emails…"))], ...writers },
  { id: "portal", q: "see why a portal notice came in", words: "portal watch buyer notice scrape public sam fit why", a: "A portal notice in Intake opens with Why this came in: the buyer, the dates, past bids like it and what to check first.", href: card("intake", 3), ways: [way("/intake/[intake_event_id]")], ...anyone },
  { id: "advance", q: "move an RFP to the next stage", words: "advance next stage move forward progress stuck status", a: "Each stage ends with one act: Record pursue decision, Confirm tier and plan, approving every answer, Sign off final QA, Authorize submission, Record receipt.", href: card("flow"), ways: [way(`${RFP}/decision`, button("Record pursue decision")), way(`${RFP}/plan`, button("Confirm tier and plan")), way(`${RFP}/review/final-qa`, button("Sign off final QA")), way(`${RFP}/submission`, button("Authorize submission")), way(`${RFP}/submission`, button("Record receipt"))], ...writers },
  { id: "the-rfp", q: "see an RFP's key facts", words: "rfp drawer panel summary files requirements facts crm contact", a: "Press The RFP in the RFP's header. The panel shows what needs you, key facts, requirements, the buyer's Q&A, files and what the CRM holds.", href: card("flow", 2), ways: [way(RFP, button("The RFP"))], ...anyone },
  { id: "overview", q: "see how far along an RFP is", words: "overview progress pace brief noticed status where it stands", a: "An RFP's Overview has the brief, where it stands, the plan's pace and what the system noticed. Find it with ⌘K: type Overview.", href: card("flow"), ways: [way(`${RFP}/overview`), way(`${RFP}/decision`, key("⌘K"))], ...anyone },
  { id: "activity", q: "see everything that happened on an RFP", words: "activity history timeline log events who did audit", a: "All activity on this RFP, at the foot of Decision, lists every act with who, when and why, and the AI's runs. Overview links it as All activity.", href: card("flow"), ways: [way(`${RFP}/decision`, link("All activity on this RFP")), way(`${RFP}/timeline`)], ...anyone },
  { id: "close-rfp", q: "close or remove an RFP", words: "close withdraw cancel duplicate delete remove reopen", a: "A super admin uses More for this RFP in its header: Close this RFP…, Reopen or Delete RFP….", href: card("flow", 1), ways: [way(`${RFP}/decision`, menu("More for this RFP"), item("Close this RFP…")), way(`${RFP}/decision`, menu("More for this RFP"), item("Delete RFP…"))], ...admins },
  { id: "rfp-details", q: "fix an RFP's name or details", words: "rename rfp details name issuer edit correct", a: "A super admin uses Edit RFP details… in More for this RFP, in the header.", href: card("flow", 1), ways: [way(`${RFP}/decision`, menu("More for this RFP"), item("Edit RFP details…"))], ...admins },

  // Who works on it
  { id: "assign", q: "assign a deal owner, lead or writer", words: "owner deal owner lead writer proposal rfp assign who plan change opportunity question", a: "On Plan & assign, Who works on it: Change sets the deal owner (sales), lead and writer; Assign questions gives questions to a writer. Or More for this RFP › Change deal owner, lead or writer.", href: card("flow", 1), ways: [way(`${RFP}/plan`, link("Change")), way(RFP, menu("More for this RFP"), item("Change deal owner, lead or writer")), way(`${RFP}/plan`, button("Assign questions"))], ...writers },
  { id: "question-owners", q: "give questions to people", words: "assign questions owner who writes question section give group", a: "On Draft › Answers, Assign questions gives a group of questions to one writer from the writing team, who owns the draft. An expert is never a question's writer, only suggested when you ask an expert.", href: card("flow", 8), ways: [way(`${RFP}/drafting`, button("Assign questions"))], ...writers },

  // Triage
  { id: "package", q: "add files to an RFP or check its package", words: "files package addendum upload add missing portal check triage", a: "On Triage › Files and checks, Add files brings in more, such as an addendum. Confirm Triage checks records that the portal and files are complete.", href: card("flow", 3), ways: [way(`${RFP}/package`, button("Add files")), way(`${RFP}/package`, button("Confirm Triage checks"))], ...writers },
  { id: "reread", q: "have the AI read the RFP again", words: "read again reread extract requirements again new version", a: "On Triage › Files and checks, or in More on Requirements, Read the RFP again… reads every file again. Rows you kept stay, and the read says what changed.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("More"), item("Read the RFP again…"))], ...writers },
  { id: "headings", q: "organize answers under headings", words: "heading section structure outline heading 1 2 3 4 organize group response word", a: "On Triage › Requirements, select the section titles and use Mark as for Heading 1 to 4. Draft groups answers under Heading 1s, and the Word export keeps them.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("Mark as"), item("Heading 1"))], ...writers },
  { id: "heading-print", q: "keep a heading out of the table of contents", words: "heading table of contents toc print proposal hide word", a: "On Triage › Requirements, open the heading, or choose In the response… from its More menu. In the response says where the heading goes: in the table of contents, in the response only, or not included.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("In the response")), way(`${RFP}/requirements`, menu("More"), item("In the response…"), menu("In the response"))], ...writers },
  { id: "question-words", q: "leave a question's words out of the response", words: "question words label hide answer only response word export delete question upon export text under heading", a: "On Triage › Requirements, open the question and set In the response to Answer only. Draft › Answers has it in More. Only the answer is included in the Word response, under its heading. Writers still see the question's words.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("In the response")), way(`${RFP}/drafting`, menu("More"))], ...writers },
  { id: "move-rows", q: "move rows under another heading", words: "move under heading section reorder order place earlier later response format section 10 nest put top first before cover", a: "On Triage › Requirements, select the rows and use Move under… to choose a heading or Top of the list. They go to the end of that section, or before the first row, in Draft and the Word response too, and keep their words and page link.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("Move under…")), way(`${RFP}/requirements`, menu("Move under…"), item("Top of the list"))], ...writers },
  { id: "not-listed", q: "add passages called page numbers or headers to the list", words: "page numbers headers not listed passage flagged missing cover page title furniture add row clear", a: "On Triage › Requirements, choose the Left off the list view. Press Add as a row beside a page number or header that belongs on the list. It becomes boilerplate, text that asks nothing of the response.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, tab("Left off the list"), button("Add as a row"))], ...writers },
  { id: "requirements", q: "fix a requirement", words: "edit requirement question kind type heading boilerplate instruction wrong join merge add remove verbatim level", a: "On Triage › Requirements, open the row: Edit fixes it, Add below adds a row and Join merges a split question (or More › Join with next…). Mark as sets the type of selected rows. A lead-in introduces questions and is included word for word.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, button("Edit")), way(`${RFP}/requirements`, button("Add below")), way(`${RFP}/requirements`, button("Join")), way(`${RFP}/requirements`, menu("More"), item("Join with next…"))], ...writers },
  { id: "how-required", q: "set the requirement level on several rows", words: "requirement level how required mandatory scored requested informational unknown level many rows bulk compliance matrix", a: "On Triage › Requirements, check the boxes of the rows and use Set requirement level on the bar above the list. Rows marked Mandatory go on the list of mandatory requirements on Submit › Checklist. The message after it has Undo.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("Set requirement level"))], ...writers },
  { id: "split", q: "split a requirement in two", words: "split divide two rows separate break apart requirement", a: "On Triage › Requirements, open the row and press Split…, or choose Split… from the row's More menu, then press the word the second row starts with and say what each part is.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, button("Split…")), way(`${RFP}/requirements`, menu("More"), item("Split…"))], ...writers },
  { id: "send-section", q: "send a section or a document to an expert", words: "send route assign section document file whole expert review sme heading", a: "On Triage › Requirements, a heading's More menu has Send this section to an expert…; it is also in the heading's detail. From Review › Expert questions, Ask an expert has Send a document…, which picks a file or a section.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("More"), item("Send this section to an expert…")), way(`${RFP}/review`, menu("Ask an expert"), item("Send a document…"))], ...writers },
  { id: "confirm-section", q: "have one expert answer cover a whole section", words: "attachment section only confirm comply one gate cover mandatory rows met expert accept written form complete signed file files", a: "On a heading's More menu, Send this section to an expert…, then choose Only confirm we can comply. If no row in the section is a gate, one gate row is added under its heading. When it passes, the section's mandatory rows count as met.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, menu("More"), item("Send this section to an expert…"))], ...writers },
  { id: "gates", q: "clear the gates", words: "gate requirement mandatory disqualify pass conditional fail", a: "Gates are requirements that can make TSI not eligible. Open each on Triage › Requirements (Show: Gate) and use Record gate decision, or decide them on Today. The AI suggests which.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, filter("Gate"), button("Record gate decision")), way("/today")], ...writers },
  { id: "send-gates", q: "send gates to experts", words: "route assign give gate gates sme smes expert experts send link links subject area owner", a: "On Triage › Requirements, use the Gate filter, select the gates and press Make links for # gates. Signet suggests each gate's expert from the subject-area owners on People. You can choose someone else. Send each new link yourself.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, filter("Gate"), button("Make links for # gates"))], ...writers },
  { id: "gate-pass", q: "know when an expert passes a gate", words: "gate gates pass passes passed experts meet cannot written agree decided", a: "A gate passes when every expert asked says We meet this. If one says TSI cannot meet it as written, the gate stays open and shows on Today for the person who sent it. That person uses Record gate decision.", href: card("flow", 4), ways: [way("/today"), way(`${RFP}/requirements`, button("Record gate decision"))], ...writers },
  { id: "put-back", q: "put back a requirement I removed", words: "undo removed deleted lost missing restore requirement row lead-in heading back", a: "On Triage › Requirements, choose the Removed rows view and press Put back. Undo on the Remove message also puts it back. For a row joined into another, Undo that join, or use Split on the row it was joined into.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, tab("Removed rows"), button("Put back"))], ...writers },
  { id: "gate-review", q: "check who made the gates", words: "gate made removed taken off not a gate review check signet suggested person missed likely gates nobody made", a: "On Triage › Requirements, the Gate column names who made or removed a gate. The Gate filter picks Signet suggested, By a person, Removed as a gate or No gate. No gate with Type Instruction and Requirement level Mandatory shows missed gates.", href: card("flow", 4), ways: [way(`${RFP}/requirements`, filter("Gate"))], ...anyone },
  { id: "fields", q: "correct a date or key fact", words: "field due date deadline fact wrong confirm value extraction not stated award month", a: "On Triage › Fields, open the row, check where it came from, and Confirm value. Award expected may be a month, such as December 2026. If the RFP does not give a field, choose Not stated in the RFP.", href: card("flow", 5), ways: [way(`${RFP}/extraction`, button("Confirm value")), way(`${RFP}/extraction`, button("Not stated in the RFP"))], ...writers },
  { id: "key-dates", q: "see an RFP's key dates", words: "key dates questions due deadline site visit pre-bid award timeline when", a: "Plan & assign lists the Key dates the buyer gave, such as when questions are due, beside the plan. Each date is confirmed on Fields.", href: card("flow", 7), ways: [way(`${RFP}/plan`)], ...anyone },
  { id: "pursue", q: "decide whether to pursue", words: "go no go bid decision triage pass tier", a: "Open the RFP's Triage › Decision. The AI suggests pursue or pass and a support tier; you Record pursue decision and say why.", href: card("flow", 6), ways: [way(`${RFP}/decision`, button("Record pursue decision"))], ...writers },
  { id: "go-no-go", q: "share the go/no-go case with leadership", words: "go no go summary leadership executive share pdf print crm note", a: "Decision links the Go/no-go summary: one page for sales and executives. Make summary builds it; Share gives someone a link, and Add to the CRM puts it on the deal.", href: card("flow", 6), ways: [way(`${RFP}/decision`, link("Go/no-go summary")), way(`${RFP}/decision/summary`, button("Make summary"))], ...writers },

  // Plan & assign
  { id: "plan", q: "confirm the tier and the plan", words: "plan tier tasks milestones kickoff confirm schedule", a: "On Plan & assign, check the tasks, milestones and kick-off questions, add a task with Add task, then press Confirm tier and plan.", href: card("flow", 7), ways: [way(`${RFP}/plan`, button("Add task")), way(`${RFP}/plan`, button("Confirm tier and plan"))], ...writers },
  { id: "buyer-qa", q: "track questions to the buyer", words: "q&a qa buyer question addendum addenda clarification", a: "Plan & assign › Buyer Q&A holds Suggested questions, what is waiting on the buyer, the answers and the addenda. Record answer keeps what the buyer said.", href: card("flow", 9), ways: [way(`${RFP}/qa`, button("Record answer"))], ...writers },

  // Draft
  { id: "draft", q: "draft answers", words: "write generate draft all ai answer response", a: "On Draft › Answers, each question is drafted from the approved library and cites its sources. Draft all, above the list, drafts every question still without one.", href: card("flow", 8), ways: [way(`${RFP}/drafting`, button("Draft all"))], ...writers },
  { id: "approve", q: "approve an answer", words: "review sign off accept approve checks flags", a: "Open the answer in Draft or Review › To approve, read its sources and any flags, then Approve answer. ⌘Z takes it back for a few seconds.", href: card("flow", 9), ways: [way(`${RFP}/review/approve`, button("Approve answer")), way(`${RFP}/drafting`, button("Approve answer"))], ...writers },
  { id: "revise", q: "change or rewrite an answer", words: "edit revise rewrite note fix tone shorter format bold bullet heading style table lead paste", a: "Edit answer has bold, italic, lists, tables and a Style menu (Heading 1 to 3, Lead) in TSI's Word styles; headings stay out of the table of contents, and pasted Word headings stay headings. Or Revise with a note to have the AI redraft it.", href: card("flow", 8), ways: [way(`${RFP}/drafting`, button("Edit answer")), way(`${RFP}/drafting`, button("Edit answer"), menu("Style"), item("Heading 1")), way(`${RFP}/drafting`, button("Revise"))], ...writers },
  { id: "checkbox-boxes", q: "mark a box on a checkbox question", words: "checkbox check box tick mark option choose all none some yes no boxes", a: "On Draft › Answers, a question whose Answer type is Checkbox shows Boxes TSI marks. Select each option TSI chooses; it saves at once, with Undo. The Document and the Word response print those boxes marked (☒).", href: card("flow", 8), ways: [way(`${RFP}/drafting`, field("Boxes TSI marks"))], ...writers },
  { id: "drafting-notes", q: "give the drafter notes for every answer", words: "drafting notes every answer always tone client name style instructions", a: "Drafting notes, on Draft › Answers, go to every answer the drafter writes. Save notes, and Make answers agree redrafts the ones already done.", href: card("flow", 8), ways: [way(`${RFP}/drafting`, button("Save notes"))], ...writers },
  { id: "document", q: "read the whole draft as it will look in Word", words: "document whole draft print preview layout sections read through", a: "Draft › Document shows the whole response in order, As in Word, with each section's answers.", href: card("flow", 8), ways: [way(`${RFP}/drafting/document`)], ...anyone },
  { id: "changes", q: "accept a proposed change to an answer", words: "proposed change ask revise suggestion accept reject waiting", a: "Proposed changes, from Ask or a reviser, wait on Draft › Proposed changes. Read each beside the answer and Accept and resolve, or reject it.", href: card("flow", 8), ways: [way(`${RFP}/drafting/changes`, button("Accept and resolve"))], ...writers },
  { id: "matrix", q: "add a compliance matrix to the response", words: "compliance matrix scope comply where answered notes crosswalk table", a: "On Draft › Compliance matrix, press Include a compliance matrix. Requirements and Proposal link to it. Each row shows where the response answers it. Connect each row to a question, or draft and approve notes for the rest.", href: card("flow", 8), ways: [way(`${RFP}/drafting/matrix`, button("Include a compliance matrix"))], ...writers },
  { id: "library-used", q: "see which library entries an RFP cites", words: "library used cited sources entries review stale owner", a: "Draft › Library used lists every entry the RFP's answers cite, with its owner and when it was last reviewed. Send for review asks owners to check them.", href: card("flow", 8), ways: [way(`${RFP}/drafting/library`, button("Send for review"))], ...writers },
  { id: "registry", q: "check the facts and numbers an RFP uses", words: "facts registry numbers claims figures proof source", a: "Draft › Facts registry lists the facts this RFP's answers state, each with its source. Library › Facts holds them for every RFP.", href: card("library", 4), ways: [way(`${RFP}/drafting/registry`), way("/content/facts")], ...anyone },
  { id: "proposal", q: "set up the cover letter and proposal", words: "proposal cover letter dear addressee signed signer closing executive summary branded template logo", a: "On Draft › Proposal, fill the Letter (Dear, Signed by, the Closing line) and the Executive summary, pick the Template and look, then Continue to Export.", href: card("flow", 11), ways: [way(`${RFP}/drafting/proposal`, field("Dear")), way(`${RFP}/drafting/proposal`, field("Signed by")), way(`${RFP}/drafting/proposal`, button("Continue to Export"))], ...writers },
  { id: "picture", q: "put a picture or org chart in an answer", words: "picture image graphic org chart png jpeg figure insert", a: "On Draft › Answers, choose More, then Put a graphic in. It picks one of the RFP's pictures, or uploads one, and places it after the paragraph you choose.", href: card("flow", 8), ways: [way(`${RFP}/drafting`, menu("More"), item("Put a graphic in"))], ...writers },

  // Experts and review
  { id: "expert", q: "ask an expert a question", words: "sme subject matter expert question ask send", a: "On an answer, choose Ask an expert (under More once it is drafted). An expert (subject matter expert) gives the facts; the writer still owns the answer. It goes to the subject's expert, or their backup while away.", href: card("practice"), ways: [way(`${RFP}/drafting`, menu("More"), item("Ask an expert"))], ...writers },
  { id: "review-link", q: "get someone outside the team to review", words: "review link share external reviewer check", a: "Choose More, then Ask an expert, then A review of the answer, and Make review link. The reviewer needs no account; nothing reaches the buyer.", href: card("flow", 9), ways: [way(`${RFP}/drafting`, menu("More"), item("Ask an expert"), item("A review of the answer"), button("Make review link"))], ...writers },
  { id: "expert-questions", q: "see what experts owe", words: "expert questions waiting reply sme owe review links packets", a: "Review › Expert questions tracks each question and review link, with who owes what. Record answer keeps a reply given by phone or email. Its Ask an expert menu has Ask a question and Send a document…", href: card("flow", 9), ways: [way(`${RFP}/review`, button("Record answer")), way(`${RFP}/review`, menu("Ask an expert"), item("Ask a question"))], ...writers },
  { id: "final-qa", q: "do final QA", words: "final qa last read check sign off whole response", a: "Once every answer is approved, Review › Final QA: Start final QA, read the whole response, then Sign off final QA.", href: card("flow", 10), ways: [way(`${RFP}/review/final-qa`, button("Start final QA")), way(`${RFP}/review/final-qa`, button("Sign off final QA"))], ...writers },

  // Submit and Debrief
  { id: "separate-files", q: "send appendices as separate files", words: "appendix appendices separate file zip portal upload attachment exhibit inside word file", a: "Each exhibit goes as a separate file, named as the proposal lists it. To put one inside the Word file, press Edit on its row under Forms and exhibits on Plan. Submit › Export says where each file goes; Download .zip holds them.", href: card("flow", 11), ways: [way(`${RFP}/plan`, button("Edit")), way(`${RFP}/export`, button("Download .zip"))], ...writers },
  { id: "export", q: "export the response", words: "download word excel submit export format docx", a: "Submit › Export makes the buyer's own format: Word, or their spreadsheet filled in place. Download the working copy gives a Word copy to edit, and Upload edited copy brings it back.", href: card("flow", 11), ways: [way(`${RFP}/export`, button("Download the working copy")), way(`${RFP}/export`, button("Upload edited copy"))], ...writers },
  { id: "word-proposal", q: "download the branded proposal in Word", words: "branded proposal word docx download logo cover letter", a: "Submit › Export has Download branded .docx: the cover, letter, executive summary and approved answers in TSI's look. Set it up first on Draft › Proposal.", href: card("flow", 11), ways: [way(`${RFP}/export`, button("Download branded .docx"))], ...writers },
  { id: "exhibits", q: "add exhibits and attachments", words: "exhibit attachment appendix file sample report financial statement upload tie", a: "Submit › Exhibits holds the files that go with the bid. Upload exhibits, or Add from the library, then Tie to a requirement.", href: card("flow", 11), ways: [way(`${RFP}/exhibits`, button("Upload exhibits")), way(`${RFP}/exhibits`, button("Add from the library"))], ...writers },
  { id: "checklist", q: "see what is left before submitting", words: "checklist submission ready readiness left blocks submit", a: "Submit › Checklist lists what is left under Readiness, then Authorize submission and, once it is sent, Record receipt.", href: card("flow", 11), ways: [way(`${RFP}/submission`, button("Authorize submission")), way(`${RFP}/submission`, button("Record receipt"))], ...writers },
  { id: "outcome", q: "record a win or loss", words: "outcome won lost award regret debrief result", a: "Record outcome on Submit › Checklist, with the reason. On Debrief, Read a notice or debrief notes takes the award or regret notice, and Fill in from this fills the form for you to check.", href: card("flow", 12), ways: [way(`${RFP}/submission/debrief`, button("Read a notice or debrief notes"), button("Fill in from this")), way(`${RFP}/submission`, button("Record outcome"))], ...writers },

  { id: "word-changes", q: "bring back answers edited in Word", words: "word upload edited copy changes back import answers accept", a: "Upload edited copy on Submit › Export brings a Word copy back. Its Changes from Word page shows each changed answer beside the draft to Accept and resolve.", href: card("flow", 11), ways: [way(`${RFP}/export`, button("Upload edited copy")), way(`${RFP}/export/changes/[import_id]`, button("Accept and resolve"))], ...writers },

  // CRM
  { id: "crm", q: "see how an RFP links to the CRM", words: "crm zoho record sync link deal write back", a: "The app reads the CRM every five minutes and links each RFP to its record. The RFP shows what the CRM holds; Settings › CRM shows what goes back.", href: card("crm"), ways: [way(`${RFP}/decision`, button("The RFP")), way("/settings/crm")], ...anyone },
  { id: "same-rfp", q: "answer Same RFP?", words: "duplicate same rfp crm match different record twice", a: "When a CRM record looks like an RFP here, Today and the RFP ask Same RFP? Pick Same RFP to link them, or Different RFPs.", href: card("crm", 2), ways: [way("/today", button("Same RFP")), way("/today", button("Different RFPs"))], ...writers },
  { id: "crm-add-again", q: "add an RFP deleted here again from the CRM", words: "deleted rfp crm sync missing not coming in add again restore zoho live", a: "An RFP deleted in the app stays out of the CRM sync. On Settings › CRM, choose Sync now, then Add it again beside the record. The next sync adds it as a new RFP; its old work does not come back.", href: card("crm"), ways: [way("/settings/crm", button("Sync now"), button("Add it again"))], ...writers },

  // Library
  { id: "library-find", q: "find an answer in the library", words: "search library entry find reuse content", a: "Type in Search the library on the Library, or press ⌘K and type the words you remember.", href: "/content", ways: [way("/content", field("Search the library")), way("/content", key("⌘K"))], ...anyone },
  { id: "library-draft", q: "draft an answer from the library", words: "draft answer from library buyer question write suggested closest", a: "Draft an answer from the library takes a buyer's question in their words, shows the closest entries, and Draft an answer from these drafts one from them.", href: "/content/search", ways: [way("/content/search", button("Draft an answer from these"))], ...writers },
  { id: "library-edit", q: "edit a library entry", words: "edit change update fix library entry format save version", a: "Open the entry and press Edit. Saving an approved entry offers Save for review or Save and approve, so every change is on record.", href: card("library", 1), ways: [way("/content/[id]", button("Edit"), button("Save for review")), way("/content/[id]", button("Edit"), button("Save and approve"))], ...writers },
  { id: "library-add", q: "add an answer to the library", words: "new entry promote add library save reuse upload word document proposal", a: "Use More, then New entry, on the Library, or Upload from Word for many. Answers approved on bids wait under From RFPs.", href: "/content/inbox", ways: [way("/content", menu("More"), item("New entry")), way("/content", menu("More"), item("Upload from Word")), way("/content/inbox")], ...writers },
  { id: "library-word", q: "review changes from a Word upload", words: "word upload changes library import accept edits", a: "A Word copy of the library brought back opens as Changes from Word: read each change beside the entry and Accept and resolve it.", href: "/content", ways: [way("/content/changes/[import_id]", button("Accept and resolve"))], ...writers },
  { id: "library-review", q: "keep library answers fresh", words: "stale recheck review owner outdated retire trust", a: "To review holds answers due a recheck. Keep, edit or retire each with Record trust decision; owners are asked first.", href: "/content/review", ways: [way("/content/review", button("Record trust decision"))], ...writers },
  { id: "library-stale", q: "see which entries are stale", words: "stale out of date old recheck due overdue filter health", a: "Library health on the Library counts the stale entries; press it to filter to them. To review lists what is due a recheck.", href: "/content", ways: [way("/content", link("Library health")), way("/content/review")], ...anyone },
  { id: "saved-view", q: "save a filtered library view", words: "save view filter list saved bookmark cleanup list assign", a: "Set the filters, then open the View menu and choose Save this view…. A writer keeps it for themselves; a super admin can name who works it in Assign to.", href: "/content", ways: [way("/content", menu("View"), item("Save this view…"), field("Assign to"))], who: "writer", shown: "writer" },
  { id: "assign-view", q: "give someone a library cleanup list", words: "assign view cleanup list someone work through joanna neil person", a: "A super admin picks the view in the View menu and uses Assign this view…. The person finds it under Assigned to me; the entries' owners do not change.", href: "/content", ways: [way("/content", menu("View"), item("Assign this view…"))], ...admins },
  { id: "library-cleanup", q: "clean up the library", words: "cleanup lists duplicates never used find replace tidy bulk", a: "On the Library, the View menu holds the Cleanup lists of entries to tidy, and Find and replace changes words across many entries at once.", href: "/content", ways: [way("/content", menu("View"), item("Cleanup lists")), way("/content", button("Find and replace"))], ...writers },
  { id: "compare", q: "merge two answers that say the same thing", words: "compare merge duplicate two answers same keep both", a: "Compare side by side on an entry opens Compare two answers: Keep both, keep one, or write a merged answer and Save merged answer.", href: "/content", ways: [way("/content/[id]", button("Compare side by side")), way("/content/[id]/compare/[other]", button("Save merged answer"))], ...writers },
  { id: "library-from-rfps", q: "add answers approved on RFPs to the library", words: "from rfps inbox approved answers bids promote add library", a: "Library › From RFPs lists answers approved on RFPs that the library does not have yet. Add to library, or Update the entry it matches.", href: "/content/inbox", ways: [way("/content/inbox", button("Add to library"))], ...writers },
  { id: "library-owners", q: "give library entries owners", words: "owner entries experts suggested owners topics match", a: "Library › Owners suggests an owner for each entry from the experts on People. Tick the ones you agree with to set them.", href: "/content/owners", ways: [way("/content/owners")], ...writers },
  { id: "facts", q: "find or fix a fact TSI states", words: "facts numbers claims registry figures proof update", a: "Library › Facts lists the numbers and claims TSI states, each with its source and owner. Every draft checks its numbers against them.", href: "/content/facts", ways: [way("/content/facts")], ...anyone },

  // People and workspace
  { id: "add-person", q: "add a person or expert", words: "people add person expert sme new subject area owner backup", a: "On People, use Add person, then set them as owner or backup of a subject area. Only a super admin can do this.", href: card("people", 1), ways: [way("/people", button("Add person"))], ...admins },
  { id: "away", q: "set someone as away", words: "vacation out of office backup cover leave", a: "On People, use Mark away and pick a date. Their questions go to their backup until they are back.", href: card("people", 2), ways: [way("/people", button("Mark away"))], ...writers },
  { id: "expert-remind", q: "remind an expert", words: "remind reminder reminders late overdue chase nudge expert sme answer due", a: "When an expert's answer is late, or due within a day, Today shows a row to the person who sent it. Press Copy reminder and paste the message into your own email. Signet sends nothing.", href: "/today", ways: [way("/today", button("Copy reminder"))], ...writers },
  { id: "expert-link", q: "give an expert a new link, or stop theirs", words: "expert link lost new link stop revoke forwarded sme review page every rfp expired", a: "Each expert has one link for every RFP. On People, the Expert links card lists every expert. Under More on their row, New link… makes a new one when they lost theirs (the earlier one stops), and Stop it ends it at once.", href: "/people#expert-links-h", ways: [way("/people", button("New link…")), way("/people", button("Stop it"))], ...writers },
  { id: "expert-link-copy", q: "copy an expert's link again", words: "copy expert link again resend lost send link url sme last opened who copied", a: "On People, the Expert links card lists every expert. Under More on their row, Copy link… shows their link to send again. Signet records who copied it. A link made before this, or one that stopped, cannot be shown: make a new link.", href: "/people#expert-links-h", ways: [way("/people", button("Copy link…"))], ...writers },
  { id: "expert-page", q: "see what an expert sees on their link", words: "expert page link view preview see their page what the expert sees sme questions answers", a: "On People, the Expert links card lists every expert. See their page opens the page the expert sees, inside Signet, with the answers they sent. Nothing can be answered there, and it works even when their link expired or was stopped.", href: "/people#expert-links-h", ways: [way("/people", link("See their page"))], ...writers },
  { id: "insights", q: "see how bids are going", words: "insights win rate report dashboard metrics leadership pipeline team data to fix wrong missing result outcome", a: "Insights shows live RFPs, what is due, the win rate and how long bids take on Leadership, with Library, Team and Data to fix beside it. Data to fix lists the records that make a number wrong, with a link to fix each one.", href: card("insights"), ways: [way("/insights", tab("Leadership")), way("/insights", tab("Library")), way("/insights", tab("Team")), way("/insights", tab("Data to fix"))], ...anyone },
  { id: "insights-export", q: "export a report to Excel", words: "export excel xlsx download report insights spreadsheet slides numbers", a: "Leadership, Library, Team and Data to fix each have Export: a summary with one sheet for each card, or every RFP behind the numbers, as an Excel file. Download on a card gives just that card's rows.", href: card("insights"), ways: [way("/insights", button("Export"))], ...anyone },
  { id: "insights-filter", q: "see numbers for one company or period", words: "filter period quarter year company entity writer insights narrow last 12 months", a: "Leadership and Team have Period, Company and, on Team, Writer above the numbers. Period changes only how bids turned out; open work is always as of today. Export follows the filter.", href: card("insights"), ways: [way("/insights", button("Period"))], ...anyone },
  { id: "settings", q: "change a setting", words: "settings configure admin policy system models agents workspace team", a: "Settings holds Workspace, Policy, CRM, Agents and System. Most of it is a super admin's to change.", href: card("admin"), ways: [way("/settings"), way("/policy"), way("/settings/crm"), way("/settings/agents"), way("/settings/system")], who: "super_admin", shown: "viewer" },
  { id: "team", q: "see who has access", words: "team members access users accounts roles who can sign in workspace", a: "Settings › Workspace lists everyone who signs in and their role. A super admin changes roles there.", href: "/settings", ways: [way("/settings")], who: "super_admin", shown: "viewer" },
  { id: "invite", q: "invite a teammate", words: "invite user account sign in role access password", a: "A super admin uses Invite someone on Settings › Workspace and copies them a one-time link. The role decides what they can change.", href: "/settings#sign-in", ways: [way("/settings", button("Invite someone"))], ...admins },
  { id: "time-zone", q: "set my time zone", words: "time zone timezone clock hours local", a: "Settings › Workspace has Your time zone. Times across the app then show in it.", href: "/settings", ways: [way("/settings", field("Your time zone"))], ...anyone },
  { id: "signet-notes", q: "teach Signet how I like things", words: "signet ask notes remember preference style always never", a: "Tell Signet in Ask, and it offers to keep it as a note. Your notes for Signet on Settings › Workspace lists them; Add a note writes one by hand.", href: "/settings", ways: [way("/settings", button("Add a note"))], ...writers },
  { id: "policy", q: "approve a policy value", words: "policy rules values approve allowance limits fresh", a: "Policy lists every rule the AI works to. A super admin opens a value and approves it or changes it.", href: "/policy", ways: [way("/policy")], who: "super_admin", shown: "viewer" },
  { id: "agents", q: "connect an outside agent", words: "agent key api claude routine connect mcp", a: "A super admin makes a key on Settings › Agents with New key, then sets what the agent may do and its daily cap.", href: "/settings/agents", ways: [way("/settings/agents", button("New key"))], ...admins },
  { id: "system", q: "see AI spend and the models", words: "system spend models ai cost keys backups health", a: "Settings › System shows the models each kind of work uses, spend against the limits, the checks, email and backups. Activity there lists every event across RFPs, with Download CSV.", href: "/settings/system", ways: [way("/settings/system"), way("/settings/system/activity", button("Download CSV"))], ...admins },
  { id: "practice", q: "practice without touching real work", words: "practice sandbox sample try learn", a: "Start practicing from the welcome on Today, or the practice chapter of the tour. Only you see the practice RFP, and the tour walks you through each act on it.", href: card("practice"), ways: [way("/today")], ...writers },
];

/** D-345. The Help page's groups, in order: each starts at its first topic and runs to the next group's. */
export const HELP_GROUPS: ReadonlyArray<{ name: string; first: string }> = [
  { name: "Every day", first: "today" },
  { name: "An RFP", first: "add-rfp" },
  { name: "Who works on it", first: "assign" },
  { name: "Triage", first: "package" },
  { name: "Plan & assign", first: "plan" },
  { name: "Draft", first: "draft" },
  { name: "Experts and review", first: "expert" },
  { name: "Submit and Debrief", first: "export" },
  { name: "CRM", first: "crm" },
  { name: "Library", first: "library-find" },
  { name: "People", first: "add-person" },
  { name: "Insights", first: "insights" },
  { name: "Settings", first: "settings" },
];

/** Topics that sit in the list near a page but belong with another group's work, by the group they show under. */
const HELP_GROUP_OF: Readonly<Record<string, string>> = {
  "expert-remind": "Experts and review",
  "expert-link": "Experts and review",
  "expert-page": "Experts and review",
  practice: "Every day",
};

/** The topics in their groups, in the file's order, leaving out groups with none of `topics`. */
export function helpGroups(topics: readonly HelpTopic[] = HELP_TOPICS): Array<{ name: string; topics: HelpTopic[] }> {
  const starts = HELP_GROUPS.map((g) => HELP_TOPICS.findIndex((t) => t.id === g.first));
  const groupOf = (t: HelpTopic) => {
    const moved = HELP_GROUP_OF[t.id];
    if (moved) return HELP_GROUPS.findIndex((g) => g.name === moved);
    const at = HELP_TOPICS.indexOf(t);
    let g = 0;
    while (g + 1 < starts.length && at >= starts[g + 1]) g++;
    return g;
  };
  return HELP_GROUPS.map((g, i) => ({ name: g.name, topics: topics.filter((t) => groupOf(t) === i) })).filter((g) => g.topics.length);
}

const STOP = new Set(["how", "do", "i", "can", "to", "a", "an", "the", "my", "is", "where", "what", "does", "of", "on", "in", "for", "with", "we", "you", "it", "this", "that", "and", "or", "me"]);

/** Words that carry meaning, lowercased, with a trailing "s", "ing" or "ed" dropped. */
export function helpWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/, "") || w);
}

/** Does the query read like a question to the app rather than a name to find? */
export const asksHow = (query: string) => /^(how|where|what|why|can i|can we|when)\b/i.test(query.trim()) || query.trim().endsWith("?");

/** Topics whose words cover the query's, best first. Needs every word to match somewhere, or most of them for a question. */
export function matchHelp(query: string, limit = 3, loose = asksHow(query)): HelpTopic[] {
  const words = helpWords(query);
  if (!words.length) return [];
  return HELP_TOPICS.map((t) => {
    const hay = helpWords(`${t.q} ${t.words}`);
    const hits = words.filter((w) => hay.some((h) => h.startsWith(w) || w.startsWith(h))).length;
    return { t, hits };
  })
    .filter((x) => x.hits === words.length || (loose && x.hits > words.length / 2))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map((x) => x.t);
}
