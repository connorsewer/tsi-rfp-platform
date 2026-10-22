/**
 * D-134. "How do I…" in ⌘K. Short, true answers to what people ask in their first weeks, each
 * with a place to go. The palette matches them word by word as the person types (no model); when
 * nothing matches, Enter on "Ask" sends the question to AI-TASK-030, which may only answer from
 * these topics and the tour's own words (lib/tour/help-answer.ts).
 */
export interface HelpTopic {
  id: string;
  /** Read as "How do I …?" */
  q: string;
  /** Other words people use for it. */
  words: string;
  a: string;
  /** Where it's done, or the tour card that shows it. */
  href: string;
}

/** A tour card, through Today, which picks the RFP to walk (D-173). */
const card = (chapter: string, step = 0) => `/today?tour=start&chapter=${chapter}${step ? `&step=${step}` : ""}`;

export const HELP_TOPICS: HelpTopic[] = [
  { id: "today", q: "see what needs me", words: "todo work queue my tasks inbox start day", a: "Today lists everything waiting on you across every RFP, soonest first. Pick one, act on it right there, and the next comes up.", href: "/today" },
  { id: "headings", q: "organize answers under headings", words: "heading section structure outline heading 1 2 3 4 organize group response word", a: "Mark section titles on Triage › Requirements as Heading 1 to 4. Draft groups answers under Heading 1s, and the Word export keeps them.", href: card("flow", 4) },
  { id: "how-it-works", q: "understand how everything fits together", words: "overview process flow guide map stages explain learn new", a: "Open How the app works from your name menu or ⌘K. It lays out each stage, who does it, where, and what moves it on.", href: "/today?guide=1" },
  { id: "add-rfp", q: "add a new RFP", words: "create new bid opportunity start import upload package", a: "On RFPs, press Add RFP (or N). Forwarded RFP emails and portal notices land in Intake, where Convert to an RFP makes one.", href: "/rfps" },
  { id: "intake", q: "deal with an email in Intake", words: "mailbox forwarded notice classify route park convert close", a: "Open the item in Intake. The AI suggests an outcome; pick one: convert it to an RFP, add it to one on file, route it, park it or close it.", href: card("intake", 2) },
  { id: "portal", q: "see why a portal notice came in", words: "portal watch buyer notice scrape public sam fit why", a: "A portal notice in Intake opens with Why this came in: the buyer, the dates, past bids like it and what to check first.", href: card("intake", 3) },
  { id: "advance", q: "move an RFP to the next stage", words: "advance next stage move forward progress stuck status", a: "Each stage ends with one act: Record pursue, Confirm tier and plan, approving every answer, Sign off final QA, Authorize submission, Record receipt.", href: card("flow") },
  { id: "pursue", q: "decide whether to pursue", words: "go no go bid decision triage pass tier", a: "Open the RFP's Triage › Decision. The AI suggests pursue or pass and a support tier; you record the call and why.", href: card("flow", 6) },
  { id: "gates", q: "clear the gates", words: "gate requirement mandatory disqualify pass conditional", a: "Gates are requirements that could rule TSI out. On Triage › Decision, or on Today, mark each pass, conditional or fail; the AI suggests which.", href: card("flow", 6) },
  { id: "requirements", q: "fix a requirement", words: "edit requirement question kind heading boilerplate instruction wrong split join merge add remove verbatim level", a: "On Triage › Requirements, Edit corrects a line, Add below inserts one (a heading by default), and Join merges a split question. Tick several and use Mark as for a kind or Heading 1 to 4.", href: card("flow", 4) },
  { id: "fields", q: "correct a date or key fact", words: "field due date deadline fact wrong confirm value extraction", a: "On Triage › Fields, open the row, check where it came from, and Confirm value. Confirmed dates feed the header, Today and the CRM.", href: card("flow", 5) },
  { id: "assign", q: "assign an owner, lead or writer", words: "owner lead writer assign who plan change", a: "Use Change owner, lead or writer in any RFP's More menu, beside its name, or Assign an owner and lead in Who's on it on Plan & assign, to set the opportunity owner, the RFP lead and the writer.", href: card("flow", 1) },
  { id: "the-rfp", q: "see an RFP's key facts", words: "rfp drawer summary files requirements facts crm contact", a: "Press The RFP in the RFP's header. It shows what needs you, key facts, requirements, the buyer's Q&A, files and what the CRM holds.", href: card("flow", 2) },
  { id: "draft", q: "draft answers", words: "write generate draft all ai answer response", a: "On Draft › Answers, each question is drafted from the approved library and cites its sources. Draft all, above the list, drafts every question still without one.", href: card("flow", 8) },
  { id: "approve", q: "approve an answer", words: "review sign off accept approve checks flags", a: "Open the answer in Draft or Review › To approve, read its sources and any flags, then Approve answer. ⌘Z takes it back for a few seconds.", href: card("flow", 9) },
  { id: "revise", q: "change or rewrite an answer", words: "edit revise rewrite note fix tone shorter format bold bullet heading style table lead paste", a: "Edit answer opens the text with bold, italic, a Style menu (Heading 1 and 2 and Lead, TSI's own styles in Word), lists and tables; a table pasted from Word or Excel stays a table. Or use Revise with a note to have the AI redraft it from the same sources.", href: card("flow", 8) },
  { id: "expert", q: "ask an expert a question", words: "sme subject matter expert question ask send", a: "On an answer, choose Ask an expert (under More once it's drafted). It goes to the subject's owner, or their backup while they're away.", href: card("practice") },
  { id: "review-link", q: "get someone outside the team to review", words: "review link share external reviewer check", a: "Choose Ask an expert, then A review of the answer, and Make review link. The reviewer needs no account; nothing reaches the buyer.", href: card("flow", 9) },
  { id: "buyer-qa", q: "track questions to the buyer", words: "q&a qa buyer question addendum addenda clarification", a: "Plan & assign › Buyer Q&A holds suggested questions, what's waiting on the buyer, the answers and the addenda.", href: card("flow", 9) },
  { id: "export", q: "export the response", words: "download word excel submit export format docx", a: "Submit › Export makes the buyer's own format: Word, or their spreadsheet filled in place. A Word copy to edit comes back in with Upload edited copy.", href: card("flow", 11) },
  { id: "outcome", q: "record a win or loss", words: "outcome won lost award regret debrief result", a: "On Debrief, record the outcome and the reason. Paste the award or regret notice and the AI fills the form for you to check.", href: card("flow", 12) },
  { id: "close-rfp", q: "close or remove an RFP", words: "close withdraw cancel duplicate delete remove reopen", a: "A super admin uses More for this RFP in its header: Close this RFP, Reopen or Delete RFP.", href: card("flow", 1) },
  { id: "crm", q: "see how an RFP links to the CRM", words: "crm zoho record sync link deal write back", a: "The app reads the CRM every five minutes and links each RFP to its record. The RFP shows what the CRM holds; Settings › CRM shows what goes back.", href: card("crm") },
  { id: "same-rfp", q: "answer Same RFP?", words: "duplicate same rfp crm match different record twice", a: "When a CRM record looks like an RFP here, Today and the RFP ask Same RFP? Pick Same RFP to link them, or Different RFPs.", href: card("crm", 2) },
  { id: "library-find", q: "find an answer in the library", words: "search library entry find reuse content", a: "Search the Library, or press ⌘K and type the words you remember.", href: "/content" },
  { id: "library-edit", q: "edit a library entry", words: "edit change update fix library entry format save version", a: "Open the entry and press Edit. Saving an approved entry offers Save for review or Save and approve, so every change is on record.", href: card("library", 1) },
  { id: "library-add", q: "add an answer to the library", words: "new entry promote add library save reuse upload word", a: "Use Add, then New entry, on the Library, or approve answers from bids under From RFPs.", href: "/content/inbox" },
  { id: "library-review", q: "keep library answers fresh", words: "stale recheck review owner outdated retire", a: "To review holds answers due a recheck. Keep, edit or retire each; owners are asked first.", href: "/content/review" },
  { id: "add-person", q: "add a person or expert", words: "people add person expert sme new subject area owner backup", a: "On People, use Add person, then set them as owner or backup of a subject area.", href: card("people", 1) },
  { id: "away", q: "set someone as away", words: "vacation out of office backup cover leave", a: "On People, use Mark away and pick a date. Their questions go to their backup until they're back.", href: card("people", 2) },
  { id: "insights", q: "see how bids are going", words: "insights win rate report dashboard metrics leadership pipeline", a: "Insights shows live RFPs, what's due, the win rate and how long bids take, plus the library and team views.", href: card("insights") },
  { id: "settings", q: "change a setting", words: "settings configure admin policy system models agents", a: "Settings holds Workspace, Policy, CRM, Agents and System. Most of it is a super admin's to change.", href: card("admin") },
  { id: "keys", q: "use the keyboard", words: "shortcuts keys hotkeys keyboard", a: "Press ? on any page for the keys that work there. ⌘K searches and jumps anywhere.", href: "/today" },
  { id: "undo", q: "undo something", words: "undo mistake take back revert", a: "Acts on Today and approvals wait a few seconds before they're final. Press ⌘Z or Undo while they do.", href: "/today" },
  { id: "invite", q: "invite a teammate", words: "invite user account sign in role access password", a: "A super admin invites people from Settings › Workspace and copies them a one-time link. The role decides what they can change.", href: "/settings#sign-in" },
  { id: "practice", q: "practice without touching real work", words: "practice sandbox sample try learn", a: "Start a practice RFP from your name menu or ⌘K. Only you see it, and the tour walks you through each act on it.", href: card("practice") },
];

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

/** Topics whose words cover the query's, best first. Needs every word to match somewhere. */
export function matchHelp(query: string, limit = 3): HelpTopic[] {
  const words = helpWords(query);
  if (!words.length) return [];
  return HELP_TOPICS.map((t) => {
    const hay = helpWords(`${t.q} ${t.words}`);
    const hits = words.filter((w) => hay.some((h) => h.startsWith(w) || w.startsWith(h))).length;
    return { t, hits };
  })
    .filter((x) => x.hits === words.length || (asksHow(query) && x.hits >= Math.max(1, Math.ceil(words.length / 2))))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map((x) => x.t);
}
