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

export const HELP_TOPICS: HelpTopic[] = [
  { id: "today", q: "see what needs me", words: "todo work queue my tasks inbox start", a: "Today lists everything waiting on you across every RFP, soonest first. Pick one, act on it right there, and the next comes up.", href: "/today" },
  { id: "add-rfp", q: "add a new RFP", words: "create new bid opportunity start import upload package", a: "On RFPs, press Add RFP (or N) and give it a name and issuer. Forwarded RFP emails land in Intake, where one click turns them into an RFP.", href: "/rfps" },
  { id: "intake", q: "deal with an email in Intake", words: "mailbox forwarded notice classify route park", a: "Each email in Intake gets a suggested outcome from the AI. Pick one: convert it to an RFP, add it to one on file, route it, park it or close it.", href: "/intake" },
  { id: "pursue", q: "decide whether to pursue", words: "go no go bid decision triage pass tier", a: "Open the RFP's Triage stage. The AI suggests pursue or pass and a support tier from the gates, fit and risk; you record the call and why.", href: "/today?tour=start&chapter=flow" },
  { id: "gates", q: "clear the gates", words: "gate requirement mandatory disqualify pass conditional", a: "Gates are requirements that could rule TSI out. On Triage, mark each one pass, conditional or fail; the AI suggests which.", href: "/today?tour=start&chapter=flow" },
  { id: "assign", q: "assign an owner or lead", words: "owner lead writer assign who plan", a: "Use Assign at the top of any RFP to set its owner and lead. Plan & assign sets who writes each answer.", href: "/today?tour=start&chapter=flow" },
  { id: "draft", q: "draft answers", words: "write generate draft all ai answer response", a: "On Draft, each question is drafted from the approved library and cites its sources. Draft one at a time, or all of them at once.", href: "/today?tour=start&chapter=flow" },
  { id: "approve", q: "approve an answer", words: "review sign off accept approve checks flags", a: "Open the answer in Draft, read its sources and any flags from the checks, then Approve. ⌘Z takes it back for a few seconds.", href: "/today?tour=start&chapter=practice" },
  { id: "revise", q: "change or rewrite an answer", words: "edit revise rewrite note fix tone shorter", a: "Edit the text in place, or use Revise with a note to have the AI redraft it from the same sources.", href: "/today?tour=start&chapter=practice" },
  { id: "expert", q: "ask an expert a question", words: "sme subject matter expert question ask send", a: "On an answer, choose Ask an expert. The question goes to the subject's owner, or their backup while they're away, and their reply can become a source.", href: "/today?tour=start&chapter=practice" },
  { id: "review-link", q: "get someone outside the team to review", words: "review link share external reviewer check", a: "Make a review link from the answer. The reviewer needs no account; their verdict comes back to you and nothing reaches the buyer.", href: "/today?tour=start&chapter=flow" },
  { id: "export", q: "export the response", words: "download word excel submit export format", a: "Submit gathers the final checks and exports in the buyer's own format: Word, or their spreadsheet filled in place.", href: "/today?tour=start&chapter=flow" },
  { id: "outcome", q: "record a win or loss", words: "outcome won lost award regret debrief result", a: "On Debrief, record the outcome and the reason. Paste the award or regret notice and the AI fills the form for you to check.", href: "/today?tour=start&chapter=flow" },
  { id: "library-find", q: "find an answer in the library", words: "search library entry find reuse content", a: "Search the Library, or press ⌘K and type the words you remember.", href: "/content" },
  { id: "library-add", q: "add an answer to the library", words: "new entry promote add library save reuse", a: "Use Add, then New entry, on the Library, or add approved answers from RFPs under From RFPs.", href: "/content/inbox" },
  { id: "library-review", q: "keep library answers fresh", words: "stale recheck review owner outdated", a: "To review holds answers due a recheck. Keep, edit or retire each; owners are asked first.", href: "/content/review" },
  { id: "away", q: "set someone as away", words: "vacation out of office backup cover leave", a: "On People, set an away date. Their questions go to their backup until they're back.", href: "/people" },
  { id: "keys", q: "use the keyboard", words: "shortcuts keys hotkeys keyboard", a: "Press ? on any page for the keys that work there. ⌘K searches and jumps anywhere.", href: "/today" },
  { id: "undo", q: "undo something", words: "undo mistake take back revert", a: "Acts on Today and approvals wait a few seconds before they're final. Press ⌘Z or Undo while they do.", href: "/today" },
  { id: "invite", q: "invite a teammate", words: "invite user account sign in role access password", a: "A super admin invites people from Settings › Team and copies them a one-time link. The role decides what they can change.", href: "/settings#sign-in" },
  { id: "practice", q: "practice without touching real work", words: "practice sandbox sample try learn", a: "Start a practice RFP from ⌘K. Only you see it, and the tour walks you through each act on it.", href: "/today?tour=start&chapter=practice" },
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
