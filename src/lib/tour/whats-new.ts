import type { Role } from "@/lib/auth/accounts";
import { atLeast } from "./how";

/**
 * D-345. What is new in Signet, newest first, in plain words for the writing team. It starts on Oct 19,
 * when the team began using Signet (Connor, 30 Oct). The Help page shows it, and Ask reads it through
 * `app_help`, so both say the same thing.
 *
 * Every PR that changes what a person sees adds one line here (AGENTS.md). One line is one change a person
 * can see, not a PR title. `whats-new.test.ts` holds the words to the plain-words rules and each link to a
 * real help topic or page.
 */
export interface WhatsNewLine {
  /** The day it went live, as YYYY-MM-DD (Eastern). */
  date: string;
  /** The page it is on, by the name the page shows. */
  place: string;
  /** One or two short sentences. */
  text: string;
  /** The "How do I…" topic that shows how, by its id in help.ts. */
  topic?: string;
  /** Or a page to open, when no topic fits. */
  href?: string;
  /** The least role that sees the change. */
  who: Role;
}

const anyone = { who: "viewer" } as const;
const writers = { who: "writer" } as const;
const admins = { who: "super_admin" } as const;

export const WHATS_NEW: WhatsNewLine[] = [
  { date: "2026-11-24", place: "Library", text: "How often a fact or an entry is checked can now be Never, for something that does not change, such as how TSI is incorporated. It then has no next check and leaves every due list. Undo takes it back.", topic: "library-owners", ...anyone },
  { date: "2026-11-24", place: "Requirements", text: "Join rows and Join with next now join rows however long they are together. Undo still puts them back.", topic: "requirements", ...writers },
  { date: "2026-11-24", place: "Changes from Word", text: "Pictures Word keeps in its older form now come back. A picture or chart Signet cannot show is named in the line after the upload, not offered to accept.", topic: "word-changes", ...writers },
  { date: "2026-11-23", place: "Requirements", text: "Select any rows, of any kind and anywhere in the RFP, and use More for # > Join rows to make them one row. A row with a draft or expert question is kept, else a question, and Undo puts them all back.", topic: "requirements", ...writers },
  { date: "2026-11-23", place: "Export", text: "The Word document and the filled spreadsheet for the buyer now hold every answer, approved or not. You no longer need to approve answers to get the file. The Word document says beside each answer if it is approved.", topic: "export", ...writers },
  { date: "2026-11-23", place: "Answers", text: "When the buyer's spreadsheet has Meets and Does Not Meet columns, each answer shows them in the buyer's words. Choose one, and the filled file gets an X in that column.", topic: "export", ...writers },
  { date: "2026-11-23", place: "Ask", text: "An answer whose question is left out of the response now drafts from every requirement under its heading, so there is no need to join rows. Ask can also say which requirements an answer covers.", ...writers },
  { date: "2026-11-23", place: "Requirements", text: "Two heading rows that were read apart, such as a number and its title, now join into one heading with More > Join with next. The rows under them stay in the section, and Undo puts both back.", topic: "headings", ...writers },
  { date: "2026-11-22", place: "RFPs", text: "The handoff card now asks \"What is waiting\" in place of \"What is blocked\", since nothing in Signet stops a bid.", ...writers },
  { date: "2026-11-22", place: "RFPs", text: "A next step you set on an RFP is now removed when the work it was about is done, and its handoff card lets you put it back. The RFP list no longer shows an old line from an earlier stage.", ...writers },
  { date: "2026-11-22", place: "Ask", text: "Ask now gives the same list of what is open before the send as the Overview, with who each thing waits on. Ask no longer says final QA waits on a check: the record keeps what was still open.", ...writers },
  { date: "2026-11-21", place: "Overview", text: "The Overview, Today, the RFP header and the RFP list now show one list of what is open before the send, with who each thing waits on. Checklist and Final QA use the same words, and nothing on the list stops you.", topic: "overview", ...writers },
  { date: "2026-11-21", place: "Today", text: "A question for the buyer that was not sent before the questions deadline now waits under Anytime, below work with a date. It no longer shows as late or as the next step.", topic: "buyer-qa", ...writers },
  { date: "2026-11-20", place: "Library", text: "Each entry and fact now has a writer, who keeps it up to date, and an expert, who gives its content and signs it off. Anyone signed in can set either, and how often it is checked. Undo takes each change back.", topic: "library-owners", ...anyone },
  { date: "2026-11-20", place: "Answers", text: "Approve no longer waits for the checks: you can approve an answer they have not read yet, and the approval records that. A claim TSI cannot make, such as ISO certified, still stops it.", topic: "revise", ...writers },
  { date: "2026-11-20", place: "Plan & assign", text: "Confirm tier and plan has Undo. The RFP goes back to Plan & assign with the tier it had, and every answer drafted since stays.", topic: "pursue", ...writers },
  { date: "2026-11-20", place: "Start", text: "Start lists the gates. Mark the gates Signet suggested as met in one press, under your name, with Undo. Gates Signet did not suggest link to their rows.", topic: "gates", ...writers },
  { date: "2026-11-19", place: "Requirements", text: "In a PDF, a short title alone on the line above a question, such as Legal Collections and Post-Judgment Services, now also becomes its own heading row. Press Read again to apply it to an RFP that was already read.", topic: "headings", ...writers },
  { date: "2026-11-19", place: "Requirements", text: "A gate no longer holds a row. Remove or join a row with a gate, and its gate is recorded as Not a gate; Undo puts it back. When scanned pages are still being read, Read again offers Read now.", topic: "gates", ...writers },
  { date: "2026-11-19", place: "RFP header", text: "Any writer can close or reopen an RFP from More for this RFP, with no line needed, and say whether a late RFP went out. A won or lost RFP reopens too; its outcome stays on the record.", topic: "close-rfp", ...writers },
  { date: "2026-11-19", place: "Requirements", text: "A bold title in front of a question, such as Service Availability, now becomes its own heading row above the question when the RFP is read. To put them back in one row, use More > Join with heading above.", topic: "headings", ...writers },
  { date: "2026-11-19", place: "Debrief", text: "Record the outcome and the debrief for any RFP, even one sent outside Signet with no receipt, and before the outcome is known.", topic: "outcome", ...writers },
  { date: "2026-11-19", place: "Decision", text: "A written reason is never needed to move on. Leave it empty and Signet records \"No reason given.\" with your name.", topic: "pursue", ...writers },
  { date: "2026-11-18", place: "Decision", text: "Nothing waits on Signet's runs any more. Record the pursue decision without a decision package, confirm the tier and plan before the plan is drafted, and take the branded proposal at every stage.", topic: "pursue", ...writers },
  { date: "2026-11-18", place: "To review", text: "Answers TSI sent word for word in 2 or more bids this year now say Sent before. Confirm on To review approves an owner's batch under your name, with Undo.", topic: "library-review", ...writers },
  { date: "2026-11-18", place: "People", text: "Pop-up windows now stay inside the screen when you choose a long value. On People, Answer length shows Standard or Full, and the list says what each one means.", topic: "drafting-speed", ...admins },
  { date: "2026-11-18", place: "Settings", text: "A super admin can turn on the AI reader for PDF and Excel proposals added to the Library. It finds more answers and keeps each one whole. A block with a price figure is never sent to the AI.", href: "/settings/system#ai-reader", ...admins },
  { date: "2026-11-18", place: "Library", text: "The cleanup list in the View menu now spells Joana's name correctly.", topic: "assign-view", ...admins },
  { date: "2026-11-18", place: "Final QA", text: "Final QA starts by itself when the last question is approved or its file is tied. You can still start it, sign it off, authorize and record the receipt at any time, with no note needed.", topic: "final-qa", ...writers },
  { date: "2026-11-18", place: "Answers", text: "Words you add to an answer through Ask no longer go to an expert by themselves. They stay marked as your words with no source, and Approve clean leaves the answer for you to read and approve.", topic: "add-words", ...writers },
  { date: "2026-11-18", place: "Send", text: "In Lite, each thing still open before the send now says who it waits on, such as \"Waiting on Neil: 3 questions.\" Questions with no writer say \"Assign someone\" and take you to Plan.", href: "/rfps", ...writers },
  { date: "2026-11-17", place: "Export", text: "Send lists fewer things: answers whose checks never read them or whose Library source changed after approval, Submission instructions read, an unread addendum and missing required files.", topic: "final-qa", ...writers },
  { date: "2026-11-17", place: "Library", text: "Facts shows each fact once, with the figure TSI uses now. An older figure it replaced no longer shows in the list.", topic: "facts", ...anyone },
  { date: "2026-11-17", place: "Facts", text: "Every writer can now add, change and confirm facts, edit RFP details, update a Library entry from an answer, and assign or archive any saved view. Undo takes each change back.", topic: "facts", ...writers },
  { date: "2026-11-17", place: "Answers", text: "The expert you choose for a question on Requirements is now the expert on Answers. Ask an expert drafts the question to that person, not to the person Signet suggested.", topic: "row-expert", ...writers },
  { date: "2026-11-17", place: "Facts", text: "Facts now shows each fact's owner, the day it was last checked, how often it is checked and when the next check is due. Filter by owner or cycle, sort by owner or by either day, and download the rows you see for Excel.", topic: "facts", ...anyone },
  { date: "2026-11-17", place: "Library", text: "Add a submitted proposal now takes the Excel or PDF file TSI sent, as well as Word. It says how many answers it found and what it left out.", topic: "library-add-proposal", ...writers },
  { date: "2026-11-16", place: "Requirements", text: "On the bar for the rows you select, Move under…, Make one gate and Join rows are now under More, and Requirement level is under Mark as. No act is hidden off the edge of the bar.", topic: "move-rows", ...writers },
  { date: "2026-11-16", place: "Start", text: "In Signet Lite, an RFP now opens on Start. It says whether the first draft is ready, shows one button for the next step, and lists the files.", topic: "package", ...writers },
  { date: "2026-11-16", place: "Requirements", text: "Select rows and press Goes in for the number selected to set where all their answers go at once, such as Word, then the buyer's spreadsheet. Undo puts each row back.", topic: "answer-place", ...writers },
  { date: "2026-11-15", place: "Expert questions", text: "Expert questions now lists the questions by person, with how many each expert has answered. By document shows them in the order of the RFP.", topic: "expert-questions", ...writers },
  { date: "2026-11-15", place: "Activity", text: "Activity now names who really did each thing, in the download too. A change Signet proposed after your press says it was started by you, and work Signet did alone says Signet.", topic: "activity", ...anyone },
  { date: "2026-11-14", place: "Decision", text: "Days left to the deadline now shows the same number on the go/no-go page, the decision page and the RFP header. On the due day it says Due today until the time passes.", topic: "package", ...writers },
  { date: "2026-11-14", place: "Files and checks", text: "When the buyer's new version drops questions, Remove from the list shows each one with its answer and open expert questions, then removes them in one step. Undo or Put back brings them back.", topic: "package", ...writers },
  { date: "2026-11-14", place: "Answers", text: "Each RFP now drafts Standard (short answers) or Full (every part in depth), starting from its deal owner's setting. Revise can redo one answer fuller or shorter.", topic: "drafting-speed", ...writers },
  { date: "2026-11-14", place: "Files and checks", text: "When the buyer renames a new version of a file, choose the earlier file under Replaces as you add it, or with the pencil. The earlier file stays listed, but Signet no longer reads or fills it.", topic: "package", ...writers },
  { date: "2026-11-14", place: "Requirements", text: "Joining, moving or marking rows on a long list, such as PECO, now shows the change sooner. Before, the whole list was drawn again after each change.", topic: "requirements", ...writers },
  { date: "2026-11-13", place: "Answers", text: "Signet now drafts every question as soon as it has read the files, before anyone confirms a file's list. If a question's words change later, its answer says so and waits for a look.", topic: "first-drafts", ...writers },
  { date: "2026-11-13", place: "Requirements", text: "Selecting rows is fast again on a long list, such as PECO. Before, each box you pressed could take a second or more.", topic: "requirements", ...writers },
  { date: "2026-11-13", place: "Decision", text: "A pursue decision no longer waits on the Triage checks. The checks stay on Files and checks, and Today asks you to check the portal and files.", topic: "package", ...writers },
  { date: "2026-11-13", place: "Requirements", text: "While Signet reads a large RFP, the status line now counts the parts it has read. A file you add while a read runs is now read before that read ends.", topic: "requirements", ...writers },
  { date: "2026-11-13", place: "Answers", text: "Signet now writes first drafts as soon as it has read the files, before anyone decides to pursue. The decision is still yours to record; drafting no longer waits for it.", topic: "first-drafts", ...writers },
  { date: "2026-11-13", place: "Requirements", text: "Rows of one spreadsheet question with several fields, such as a contact's name and title, now show the field first. The Listed twice view shows each question listed twice for one answer cell, so you can remove the copy.", ...writers },
  { date: "2026-11-13", place: "Send", text: "When you bring back an Excel file with answers you already brought back, Signet now says so and links to the earlier file, where those changes wait for you. Answers typed into empty cells now count.", topic: "excel-changes", ...writers },
  { date: "2026-11-13", place: "Settings", text: "You can now choose Lite in Settings, or Use Lite in an RFP's More menu. Lite shows five tabs on an RFP, Start, Plan, Draft, Sign-off and Send, over the same pages. Full at the end of the tabs goes back.", topic: "lite", ...anyone },
  { date: "2026-11-13", place: "Send", text: "An Excel file you bring back now finds answers on rows that repeat one question, as PECO's questionnaire does, and each typed answer is one change to accept.", topic: "excel-changes", ...writers },
  { date: "2026-11-12", place: "Answers", text: "Once drafting is allowed, Signet now writes first drafts for you, with a best guess where the library has nothing. Take back the first drafts, in More, removes them, and Put back returns them.", topic: "first-drafts", ...writers },
  { date: "2026-11-12", place: "Requirements", text: "Each question and gate now has an expert: a person, a department, or No expert when the writer drafts it. Choose Change expert… from the row's More menu. Until someone chooses, the row shows Signet's suggestion.", topic: "row-expert", ...writers },
  { date: "2026-11-11", place: "Ask", text: "On an RFP page, Ask now makes a change that Undo can take back right away, and says what it did. Sending, approving and anything Undo cannot take back still wait for you to press.", ...writers },
  { date: "2026-11-11", place: "Send", text: "You can now edit answers in the buyer's spreadsheet in Excel. Choose Work in Excel, then Download for Excel, and bring the file back. Each changed answer waits for you to accept it.", topic: "excel-changes", ...writers },
  { date: "2026-11-11", place: "Requirements", text: "Signet now reads an Excel file the way you see it in Excel. It leaves out hidden sheets, columns and rows, and it shows each row's dropdown choices. Press Read again on the file to use it.", topic: "reread", ...writers },
  { date: "2026-11-11", place: "Answers", text: "When the buyer's spreadsheet has Yes, partly, Yes, fully and No columns, each answer shows them. Choose one, and the filled file gets an X in that column.", topic: "export", ...writers },
  { date: "2026-11-11", place: "Today", text: "The CRM no longer moves an RFP your team works on. When it says a bid went out or has a result, Today asks a person to record it.", topic: "crm", ...writers },
  { date: "2026-11-11", place: "Overview", text: "The Overview shows the buyer's scope only when the read found it or a person confirmed it, the same as the other facts.", topic: "overview", ...anyone },
  { date: "2026-11-10", place: "Triage › Requirements", text: "Forms and exhibits shows where each form stands, and the form with an action waiting comes first. Link a form to its pages in the RFP, send it to one expert to fill in, and use the completed copy they send back.", topic: "send-form", ...writers },
  { date: "2026-11-10", place: "Overview", text: "Counts of finished questions now include file uploads and buyer forms that are attached, so the Overview, the stage bar, People and Leadership match Send.", topic: "overview", ...anyone },
  { date: "2026-11-10", place: "Insights", text: "On Leadership, an RFP that is pursued but has no plan yet now counts under Plan & assign, as it does on the RFP's stage bar. It used to count under Triage.", topic: "insights", ...anyone },
  { date: "2026-11-10", place: "Changes from Word", text: "When you merge cells in a table in the Word copy, each cell now comes back under its own column. Signet still splits the merged cells, with the words in the first one.", topic: "word-changes", ...writers },
  { date: "2026-11-10", place: "Requirements", text: "When you send work to an expert who already has a link, Signet now shows you that link right away, to send again. You do not need to copy it from People.", topic: "send-gates", ...writers },
  { date: "2026-11-10", place: "Requirements", text: "In Send gates, Someone else is now called A person, and it says that Signet makes a link to copy. A department gets an Excel or Word file to email instead.", topic: "send-gates", ...writers },
  { date: "2026-11-10", place: "Draft › Answers", text: "The answer editor has Picture, and you can paste or drop one picture in. When you paste words and pictures from Word, the words come in and a line says how many pictures did not.", topic: "picture", ...writers },
  { date: "2026-11-10", place: "Settings", text: "A read-only agent key made by a super admin can now check the site after each update: whether the new version started, and any errors it had in its first 30 minutes. It cannot change anything.", topic: "agents", ...admins },
  { date: "2026-11-10", place: "Draft › Answers", text: "When someone saves an answer while you edit it, your words stay in the editor. A note says who saved first and when, and you can save your words as the next version or show theirs.", topic: "revise", ...writers },
  { date: "2026-11-10", place: "Export", text: "When Signet no longer has the buyer's workbook, its row says so instead of offering a download that gives you a text file. A download that cannot be made brings you back to this page with a line that says why.", topic: "export", ...writers },
  { date: "2026-11-10", place: "Requirements", text: "Experts can now answer a gate with This is not ours and say who should answer. The gate stays open, and Today shows who they named so you can send it on.", topic: "gates", ...writers },
  { date: "2026-11-10", place: "Ask", text: "Ask now explains how to make a gate, how to download the gates, and what the Confirm checks button on Files and checks records. When you ask how to do something, Ask gives the steps and changes nothing.", topic: "make-gate", ...writers },
  { date: "2026-11-10", place: "Requirements", text: "Download gates shows who is assigned to each gate: an Assigned to column in Excel, and a line under each gate in Word and in the text to copy. It is empty when nobody is assigned.", topic: "gate-review", ...writers },
  { date: "2026-11-10", place: "Draft › Proposal", text: "Rows you join on Requirements now show in the branded proposal as the RFP shows them. Each joined row is its own line or bullet, with one answer box under the last one.", topic: "proposal", ...writers },
  { date: "2026-11-09", place: "Export", text: "The filled spreadsheet now keeps everything else in the buyer's file exactly as they sent it. If the buyer's file changed after Signet read it, the download says to press Read this file again first.", topic: "export", ...writers },
  { date: "2026-11-09", place: "Plan & assign", text: "A task or milestone name is now a link to the page where its work is done, such as Requirements for gates or Submit › Checklist for the submission. A task you added yourself has no link.", topic: "plan", ...writers },
  { date: "2026-11-09", place: "Plan & assign", text: "On a phone, each task shows its due date, owner and status under its name, so no word is cut. The count line no longer repeats the status.", topic: "plan", ...writers },
  { date: "2026-11-09", place: "Requirements", text: "Send gates › A person now starts with the person in Who confirms we can comply on the row. It suggests the subject area's expert only when the row has nobody.", topic: "gates", ...writers },
  { date: "2026-11-09", place: "Draft › Answers", text: "When you approve an answer, the expert questions Signet drafted for it and nobody sent are withdrawn. Questions a person wrote or sent stay. Send the answer back, and those questions wait to be sent again.", topic: "expert", ...writers },
  { date: "2026-11-09", place: "Requirements", text: "Send gates › Someone else now starts with the person in Who confirms we can comply on the row. It suggests the subject area's expert only when the row has nobody.", topic: "gates", ...writers },
  { date: "2026-11-09", place: "Requirements", text: "When an RFP item says Select one, check its gate rows and use Make one gate…. The expert then says which choice is true for TSI, and the gate passes only when every expert names the same one.", topic: "gate-one-choice", ...writers },
  { date: "2026-11-08", place: "Requirements", text: "Send gates to a whole department, such as Finance, with a reply-by date. Each department has its own page with what is waiting for it, and Today shows a line to remind them.", topic: "department-send", ...writers },
  { date: "2026-11-08", place: "Ask", text: "When Ask adds someone to a department, you choose the line of business on its card. Ask never chooses it for you.", topic: "departments", ...writers },
  { date: "2026-11-08", place: "Library", text: "In the evening, a file no longer shows as expired a day early, and a new fact is no longer dated tomorrow. Dates now use TSI's Eastern time. Dates already saved do not change.", topic: "facts", ...writers },
  { date: "2026-11-07", place: "Draft › Answers", text: "Answers says which part of a question the library does not cover. Write a best guess adds wording with a blank for each TSI fact, and a blank stops the bid until it is filled.", topic: "best-guess", ...writers },
  { date: "2026-11-07", place: "Draft › Proposal", text: "The letter is one Letter box with real paragraphs, and Signet drafts it from the answers. Edited in Word? Upload the copy is in the side panel.", topic: "proposal", ...writers },
  { date: "2026-11-07", place: "Changes from Word", text: "Words typed outside the Letter box come back as one letter to choose. Comments on the cover and letter have a card of their own and never land on an answer.", topic: "word-changes", ...writers },
  { date: "2026-11-07", place: "Export", text: "Exhibits now go to the buyer as separate files. The branded proposal lists each one in the buyer's words and order, and the .zip uses the same names, such as Appendix A - Work plan.pdf.", topic: "separate-files", ...writers },
  { date: "2026-11-07", place: "Submit › Checklist", text: "After a branded proposal download, the checklist reminds you to add the client's logo and sign the letter. Mark each done yourself; neither blocks the submission.", topic: "checklist", ...writers },
  { date: "2026-11-07", place: "People", text: "People has a Departments card: Finance, HR, Compliance and legal, IT and Other. Writers add and remove each department's members, and Download gates now shows these names.", topic: "departments", ...writers },
  { date: "2026-11-07", place: "Every page", text: "A change you save while Signet restarts is sent again after a few seconds, under a line that says so, instead of being lost.", ...anyone },
  { date: "2026-11-07", place: "Requirements", text: "When the RFP has a table to fill in, such as a price table, the row keeps it as a table. Its first draft is that table with the labels filled in, and the price cells left empty for the person who owns pricing.", topic: "requirements", ...writers },
  { date: "2026-11-07", place: "Proposed changes", text: "A rewrite made before you saved the answer again can no longer be accepted on top of your edits. Its card shows the answer's words now and Redo on the latest words, which rewrites them with the same note.", topic: "changes", ...writers },
  { date: "2026-11-07", place: "Ask", text: "When a rewrite reads the same as the answer, Ask says why: its sources may not say what you asked. Give Ask the exact words to add, with a short heading on the first line if you want one.", topic: "add-words", ...writers },
  { date: "2026-11-07", place: "Ask", text: "Give Ask the exact words of a promise, and Ask puts them on a card for you to add to an answer, where you choose. They stay marked as having no source, and the answer waits for an expert's review.", topic: "add-words", ...writers },
  { date: "2026-11-06", place: "Ask", text: "Ask does not add a promise to an answer when no TSI source holds it, even after you say yes. Ask now says this plainly and offers an expert question about it, or the Answers page to type the words.", topic: "expert", ...writers },
  { date: "2026-11-06", place: "Requirements", text: "On a smaller screen, the bar above the list now moves Find and its buttons to a second line when they do not fit. Nothing is cut off, such as More.", topic: "requirements", ...writers },
  { date: "2026-11-06", place: "Ask", text: "Ask can make the gate download for you: an Excel file, a Word file or text to copy, for one expert group or all. You press the card, and you send it yourself.", topic: "gate-review", ...writers },
  { date: "2026-11-06", place: "Expert questions", text: "When an expert sends back a completed form, press Use this copy under the file and choose the form. Signet adds a copy to Exhibits and marks the form provided. Undo takes both back.", topic: "expert-copy", ...writers },
  { date: "2026-11-06", place: "Draft › Answers", text: "A heading that starts with a word like myTSI or eCommerce now stays a heading. When a heading must start with a capital letter, the editor marks it and says which word to change.", topic: "revise", ...writers },
  { date: "2026-11-06", place: "Draft › Proposal", text: "A question you send to the buyer's form stays in the proposal under its heading, with \"See the buyer's form.\" where the answer goes. Final check lists these sections, so you can check each form goes with the bid.", topic: "proposal", ...writers },
  { date: "2026-11-06", place: "Buyer Q&A", text: "Suggested questions now come from every file that is part of the RFP, such as addendum files and forms, not only from the Requirements list. A question about a file shows the file and page in front of it.", topic: "buyer-qa", ...writers },
  { date: "2026-11-06", place: "Answers", text: "A draft now starts each part of a long answer with a heading.", topic: "draft", ...writers },
  { date: "2026-11-06", place: "Draft › Proposal", text: "A field that is still to fill no longer has a red border. Red shows only when a save fails.", topic: "proposal", ...writers },
  { date: "2026-11-06", place: "Plan & assign", text: "The task table says the usual status once, such as \"5 tasks, none started\". A task with a different status stands out.", topic: "plan", ...writers },
  { date: "2026-11-06", place: "Decision", text: "Every time on Decision now says its time zone, such as \"Central time\".", topic: "pursue", ...writers },
  { date: "2026-11-06", place: "Export", text: "In the Word files you download, a heading no longer ends with the colon the RFP gave it. Requirements still shows the words as the RFP wrote them.", topic: "export", ...writers },
  { date: "2026-11-06", place: "Proposal", text: "On the last page of the branded proposal, the blue line now sits under the logo instead of through it, and a long title on the dark cover wraps before the blue square. This is the same in all five templates.", topic: "word-proposal", ...writers },
  { date: "2026-11-05", place: "Sign in", text: "Wrong passwords now count for each person. When someone at your office types a wrong password many times, that person waits, and the rest of the office can still sign in. Nobody who is already signed in is stopped.", ...anyone },
  { date: "2026-11-05", place: "Library", text: "On Library › Facts, the list of figures the registry says differently no longer offers a company-wide figure for a sentence that names a client, such as a buyer TSI bid for.", topic: "facts", ...admins },
  { date: "2026-11-05", place: "Requirements", text: "In the Gates view, More › Download gates makes an Excel file, a Word file or text to copy, for one expert group or all of them, to send to experts by email. Signet records who downloaded which gates.", topic: "download-gates", ...writers },
  { date: "2026-11-05", place: "Expert questions", text: "With Only confirm we can comply, the expert can add files to the answer. Signet does not read them, and the answer counts only on the gates the section had when you sent it.", topic: "confirm-section", ...writers },
  { date: "2026-11-05", place: "Requirements", text: "When the list has rows from two or more files, each row says which file it came from. A row whose words a person changed says Words changed, and its detail shows who, when and the words before.", topic: "requirements", ...writers },
  { date: "2026-11-05", place: "Settings", text: "When you are the only super admin, Signet does not make a new sign-in link for you, because the link would remove your password. Make someone else a super admin first.", topic: "invite", ...admins },
  { date: "2026-11-05", place: "Ask how", text: "Answers from Ask how in the command menu count toward your own AI allowance, like the rest of Ask.", topic: "help", ...anyone },
  { date: "2026-11-05", place: "Requirements", text: "Type, Requirement level and Answer type: each of these columns now shows its usual value on every row, in grey. Join works again when one row has no page link.", topic: "put-back", ...writers },
  { date: "2026-11-05", place: "Files and checks", text: "Add files and the pencil on a file now ask one question: What is this file? Signet fills in a guess from the name when it is clear. Otherwise you choose.", topic: "package", ...writers },
  { date: "2026-11-05", place: "Library", text: "On Library › Facts, the list of figures the registry says differently no longer offers a company-wide figure for a TSI Canada answer or a bare number. Approve all shows only when every answer states the same figure.", topic: "facts", ...admins },
  { date: "2026-11-04", place: "Library", text: "On Library › Facts, Review the changes lists library answers whose wording does not match a confirmed fact. Select the answers to change, then Apply. Undo puts the old words back.", topic: "facts", ...admins },
  { date: "2026-11-04", place: "Library", text: "Add a submitted proposal reads Word files again. Before this fix, every .docx was refused with \"That file could not be read as a Word document.\"", topic: "library-add", ...writers },
  { date: "2026-11-04", place: "Requirements", text: "Requirements is simpler. The file that needs you is at the top, the File filter shows one file at a time, removed rows and passages left off the list are views, and the compliance matrix is in More.", topic: "put-back", ...writers },
  { date: "2026-11-04", place: "Library", text: "Adding a submitted proposal that TSI approved before it was sent? Select that choice, and its answers are approved under your name with the buyer and date. Entries the checks flag wait.", topic: "library-add", ...admins },
  { date: "2026-11-04", place: "Fields", text: "Award expected takes a day or a month only, such as December 2026. When the RFP does not give a field, such as the pre-bid meeting, choose Not stated in the RFP and Today stops asking for it. Undo takes it back.", topic: "fields", ...writers },
  { date: "2026-11-04", place: "Requirements", text: "Rows you moved with Move under… keep their place when you use Read the RFP again or Read this file again. Draft and the Word response keep that order too.", topic: "move-rows", ...writers },
  { date: "2026-11-04", place: "Requirements", text: "The counts on Requirements match now. A question the last library check did not see shows as not checked yet, and the check runs again by itself after Read the RFP again.", topic: "requirements", ...writers },
  { date: "2026-11-03", place: "Draft", text: "On Draft › Proposal, an empty field shows an example inside the box. The lines under the fields are shorter.", topic: "proposal", ...writers },
  { date: "2026-11-03", place: "Every page", text: "On a phone, tap the (i) next to a line to read more. Tap it again, or anywhere else, to close it.", topic: "help", ...anyone },
  { date: "2026-11-03", place: "Dialogs", text: "Dialogs and forms are shorter. Each dialog says what happens, in one or two sentences; form hints keep only formats and limits.", topic: "reread", ...writers },
  { date: "2026-11-03", place: "Submit", text: "Submit and Review pages are shorter. The lines that explained a page are gone; the states, blockers and limits stay.", topic: "export", ...writers },
  { date: "2026-11-03", place: "Draft", text: "Draft pages are shorter. The lines that explained drafting, the file or the template are gone; the states, costs and limits stay.", topic: "proposal", ...writers },
  { date: "2026-11-02", place: "Expert questions", text: "Copy subject and body, Change due date and Change expert are in More on the question. Their answer comes right after the question.", topic: "expert-questions", ...writers },
  { date: "2026-11-02", place: "Fields, Library used and Intake", text: "Each table says its usual value once, above the rows. Only the rows that differ show a value.", ...anyone },
  { date: "2026-11-02", place: "Requirements", text: "The requirement words use more of the row. In the Gates view, a gate that is only open shows nothing, and the line above the list says so.", topic: "requirements", ...writers },
  { date: "2026-11-02", place: "RFPs and Intake", text: "A late next step now shows Late on RFPs too, not only on Today. Intake says when the oldest item is late. A late item is blue on every page when it is yours.", topic: "today", ...anyone },
  { date: "2026-11-02", place: "Plan", text: "Decision and Plan pages are shorter. The lines that explained a page are gone; the states and links stay.", topic: "plan", ...writers },
  { date: "2026-11-02", place: "Every page", text: "Times read the same way on every page, with the zone as a name, for example “Sep 24, 11:54 PM Central time”.", ...anyone },
  { date: "2026-11-02", place: "Requirements", text: "Send a whole section to one expert with Only confirm we can comply. If no row in the section is a gate, Signet adds one gate row under its heading. When that gate passes, the section's mandatory rows count as met.", topic: "confirm-section", ...writers },
  { date: "2026-11-02", place: "Library", text: "Library and Insights pages are shorter. The lines that explained a page are gone; the counts and states stay.", href: "/content", ...anyone },
  { date: "2026-11-02", place: "Requirements", text: "The page beside the list has a box with the page number. Type a page number and press Enter to go to that page.", topic: "requirements", ...writers },
  { date: "2026-11-02", place: "Settings", text: "Settings pages are shorter. Each group keeps only the line that says its state or a limit.", href: "/settings", ...anyone },
  { date: "2026-11-02", place: "Every page", text: "The blue line with Take the tour under page titles is gone. The tour is in the Account menu, and Help lists every How do I topic.", topic: "tour", ...anyone },
  { date: "2026-11-02", place: "Every RFP", text: "On a phone, the RFP name shows in full on up to three lines. The deadline and your next step share one line under it.", topic: "the-rfp", ...anyone },
  { date: "2026-11-02", place: "Requirements", text: "A row removed by mistake can be put back. Open “N rows were removed” under its file and choose Put back. Undo on the Remove message also puts it back.", topic: "put-back", ...writers },
  { date: "2026-11-02", place: "Help", text: "Help is at the bottom of the rail. It lists every How do I topic for your role, and What is new lists each change since Oct 19.", topic: "help", ...anyone },
  { date: "2026-11-02", place: "Files", text: "When a PDF draws a heading's number as a small picture, Signet now reads the number. Read the file again to give its headings their numbers.", topic: "reread", ...writers },
  { date: "2026-11-02", place: "Requirements", text: "You can leave a question's words out of the Word response. Only its answer is included, under its heading. Use this for a question you added only so there is a place for text under a heading.", topic: "question-words", ...writers },

  { date: "2026-10-30", place: "Expert questions", text: "Due dates for experts now skip Saturday and Sunday. The Due choices show the date, for example “Tue, Nov 4”.", topic: "expert", ...writers },
  { date: "2026-10-30", place: "Expert questions", text: "Before a question is sent, Signet can make short statements from the draft answer. The expert answers Yes, No or Change for each statement.", topic: "expert", ...writers },
  { date: "2026-10-30", place: "Expert questions", text: "An expert can send up to five files in one reply. A writer can also add a file the expert sent by email. Signet reads it, and the writer records the answer.", topic: "expert-questions", ...writers },
  { date: "2026-10-30", place: "People", text: "People has an Expert links card. Writers can see each expert's page there and copy their link.", topic: "expert-link", ...writers },
  { date: "2026-10-30", place: "Feedback", text: "The Feedback box opens at once. The picture of the page is added a moment later. You can send without it.", topic: "feedback", ...anyone },
  { date: "2026-10-30", place: "Settings › CRM", text: "After Sync now, an RFP that was deleted in Signet has Add it again. Press it to bring the CRM record back in.", topic: "crm-add-again", ...writers },
  { date: "2026-10-30", place: "Requirements", text: "Passages that Signet left off as page numbers or headers have Add as a row. Move under… can also put rows at the top of the list.", topic: "not-listed", ...writers },
  { date: "2026-10-30", place: "Requirements", text: "When you join rows, the new row keeps their lines, bullets and numbers.", topic: "requirements", ...writers },
  { date: "2026-10-30", place: "Requirements", text: "Signet leaves off the list only text that is clearly a page number or a page header.", topic: "not-listed", ...writers },
  { date: "2026-10-30", place: "Close this RFP", text: "When you close an RFP as a duplicate, its CRM link moves to the RFP you keep if the CRM deleted that RFP's own record.", topic: "close-rfp", ...admins },

  { date: "2026-10-29", place: "Draft › Answers", text: "On a Checkbox question, select the boxes TSI marks. The Word response shows those boxes marked.", topic: "checkbox-boxes", ...writers },
  { date: "2026-10-29", place: "Draft › Answers", text: "The editor has TSI Heading 3. Headings you paste from Word stay headings. As in Word now looks like the Word file.", topic: "revise", ...writers },
  { date: "2026-10-29", place: "Draft › Compliance matrix", text: "The compliance matrix has its own tab. The list on Triage › Checklist is now called Mandatory requirements.", topic: "matrix", ...writers },
  { date: "2026-10-29", place: "Insights", text: "Press a bar to see the RFPs it counts. You can also download Insights as an Excel file.", topic: "insights", ...anyone },
  { date: "2026-10-29", place: "Insights", text: "Leadership and Team have Period and Company above the numbers. Team also has Writer.", topic: "insights-filter", ...anyone },
  { date: "2026-10-29", place: "Every RFP", text: "The top of an RFP has two rows. The full name is on the first row. Facts and buttons are on the second.", topic: "the-rfp", ...anyone },
  { date: "2026-10-29", place: "Every page", text: "Late work has one Late mark, with the same words, on every page.", topic: "today", ...anyone },
  { date: "2026-10-29", place: "Every page", text: "When Signet is updated while a page is open, the page says to reload. What you typed is kept.", ...anyone },
  { date: "2026-10-29", place: "Every page", text: "Many labels and messages now use simpler words.", ...anyone },

  { date: "2026-10-28", place: "Insights", text: "Insights has a Data to fix tab. It lists RFPs with facts that are missing or wrong.", topic: "insights", ...anyone },
  { date: "2026-10-28", place: "Ask", text: "When Ask links to a page, its button names the card it opens there.", ...anyone },
  { date: "2026-10-28", place: "Phone", text: "On a phone, every button and link is large enough to press with a finger.", ...anyone },

  { date: "2026-10-27", place: "Today", text: "When an expert's answer is late, Today shows a row with a reminder you can copy and send.", topic: "expert-remind", ...writers },
  { date: "2026-10-27", place: "Draft › Compliance matrix", text: "The Word response can include a compliance matrix, with the page where each requirement is answered.", topic: "matrix", ...writers },
  { date: "2026-10-27", place: "Requirements", text: "Move under… puts the rows you select under a heading, earlier or later in the list.", topic: "move-rows", ...writers },
  { date: "2026-10-27", place: "Requirements", text: "Set the requirement level on many rows at once, from the bar at the bottom of the list.", topic: "how-required", ...writers },
  { date: "2026-10-27", place: "Requirements", text: "A section with nothing to decide goes to an expert as one gate row.", topic: "send-section", ...writers },
  { date: "2026-10-27", place: "Draft › Answers", text: "Signet does not choose a question's writer by itself. The writing team chooses the writer.", topic: "question-owners", ...writers },
  { date: "2026-10-27", place: "Library › Facts", text: "A super admin can add a fact with Add a fact.", topic: "facts", ...admins },

  { date: "2026-10-26", place: "Requirements", text: "Requirements shows every gate beside the file, says who made it, and can show only your gates.", topic: "gate-review", ...writers },
  { date: "2026-10-26", place: "RFPs", text: "An RFP's deal owner comes from the CRM deal's owner and stays up to date.", topic: "crm", ...anyone },
  { date: "2026-10-26", place: "RFPs", text: "An RFP the CRM marks as future comes into Signet when the CRM says it is live.", topic: "crm", ...anyone },
  { date: "2026-10-26", place: "Submit › Checklist", text: "The checklist asks “Did this go out?” after the response is sent.", topic: "checklist", ...writers },

  { date: "2026-10-25", place: "Phone", text: "On a phone, lists show as rows. Filters and a row's details open from the bottom of the screen.", ...anyone },

  { date: "2026-10-23", place: "Requirements", text: "When a gate goes to several experts, each expert gives their own answer. The gate passes only when all of them say TSI meets it.", topic: "gate-pass", ...writers },
  { date: "2026-10-23", place: "Requirements", text: "You can send a whole file, or one heading's section, to an expert.", topic: "send-section", ...writers },
  { date: "2026-10-23", place: "Requirements", text: "Select rows that sit next to each other and join them into one row. The message after it has Undo.", topic: "requirements", ...writers },
  { date: "2026-10-23", place: "Files", text: "Signet reads every file you add. Files shows what Signet did with each one.", topic: "package", ...writers },
  { date: "2026-10-23", place: "Draft › Proposal", text: "Every proposal has an executive summary unless you say no. Signet drafts it from the answers, and the page saves as you type.", topic: "proposal", ...writers },
  { date: "2026-10-23", place: "Changes from Word", text: "Edits to the executive summary, the letter and the closing page come back from Word as changes to accept.", topic: "word-changes", ...writers },
  { date: "2026-10-23", place: "People", text: "Each expert has one link for every RFP.", topic: "expert-link", ...writers },
  { date: "2026-10-23", place: "Every RFP", text: "The salesperson on an RFP is called the deal owner. The person who writes an answer is called the writer.", topic: "assign", ...writers },

  { date: "2026-10-22", place: "Draft › Answers", text: "Answers can have headings, tables and a Lead paragraph. They keep TSI's styles in Word.", topic: "revise", ...writers },
  { date: "2026-10-22", place: "Draft › Answers", text: "Each line in an answer is its own paragraph, in Signet and in Word.", topic: "revise", ...writers },
  { date: "2026-10-21", place: "Every page", text: "⌘K, the tour and Ask answer “How do I…” questions from the same help topics.", topic: "search", ...anyone },
  { date: "2026-10-20", place: "Requirements", text: "Each heading can be in the table of contents, in the response only, or left out.", topic: "heading-print", ...writers },
  { date: "2026-10-20", place: "Plan & assign", text: "Plan & assign lists the buyer's key dates in one place. Today reminds you before each one.", topic: "key-dates", ...anyone },
  { date: "2026-10-19", place: "Library", text: "Add a submitted proposal, under Add, takes a Word response TSI already sent. Its answers go to Library › From RFPs.", topic: "library-from-rfps", ...writers },
  { date: "2026-10-19", place: "Settings", text: "A change in Settings that reaches everyone shows a review step first.", topic: "settings", ...admins },
];

/** The lines this role sees, newest first. */
export const whatsNewFor = (role: Role, lines: readonly WhatsNewLine[] = WHATS_NEW) => lines.filter((l) => atLeast(role, l.who));

/** Where a line's Show me goes: its help topic on the Help page, or its page. */
export const whatsNewHref = (l: WhatsNewLine) => (l.topic ? `/help#${l.topic}` : (l.href ?? null));

/** The newest day in the list, for the dot on Help. */
export const LATEST_NEW = WHATS_NEW.reduce((a, l) => (l.date > a ? l.date : a), "");
