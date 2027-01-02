/**
 * D-617. The most comment lines each folder of src may hold (tests left out). Cutting comments lowers a folder's
 * number in the same PR. A PR that must add comments raises its folder's number here to the next multiple of ten,
 * with a one-line reason beside it, so stacked PRs seldom edit the same line; this never blocks a bid fix (D-545).
 * This file is not counted, so a reason here never raises `lib/design`.
 */
export const COMMENTS_LEFT: Readonly<Record<string, number>> = {
  // D-591 raised ten folders by 47 lines in all: the writer-word modules, after cutting 87. D-619 raised config, lib/rfp and lib/shell by 7: the team features switch; PR 2 raised lib/rfp, lib/shell and components/policy by 1 each (shown stage, shown link, switch hook).
  "app": 35,
  "app/.well-known": 1,
  "app/api": 181,
  "app/content": 240, // D-627: the From RFPs page opens one bid
  "app/feedback": 16,
  "app/help": 3,
  "app/insights": 21,
  "app/intake": 55,
  "app/people": 20,
  "app/policy": 11,
  "app/r": 185,
  "app/rfps": 820, // D-652: Undo of adding files
  "app/settings": 303,
  "app/sign-in": 10,
  "app/today": 38,
  "app/welcome": 3,
  "app/work": 12,
  "components/activity": 23,
  "components/agents": 15,
  "components/ask": 575, // two whys restored in ask-panel at code review
  "components/auth": 11,
  "components/brand": 5,
  "components/decide": 200,
  "components/evals": 19,
  "components/evidence": 90,
  "components/exhibits": 115,
  "components/export": 104,
  "components/extract": 900, // A long Requirements list draws only the rows on screen.
  "components/feedback": 28,
  "components/go-no-go": 28,
  "components/help": 26,
  "components/insights": 178,
  "components/intake": 86,
  "components/library": 480, // why a From RFPs press asks for the page again only when it is refused
  "components/matrix": 32,
  "components/package": 170, // D-652: Undo of adding files
  "components/people": 103,
  "components/policy": 41,
  "components/qa": 19,
  "components/radar": 7,
  "components/review-link": 129,
  "components/rfp": 521,
  "components/shell": 620, // Held Undo: Sonner dismisses every toast when given no id.
  "components/submission": 91, // zoom-out step 5: the final the team submitted
  "components/today": 228,
  "components/tsi": 850, // D-653: the style menu, the word styles, the paper context and how each offered style reads on screen; what the editor does where tiptap 3.35 would join pasted lines or delete list letters
  "components/ui": 210, // useRowWindow: one table body that draws only the rows on screen.
  "components/work": 20,
  "components/write": 1270, // D-658: the open answer on Draft and when an open edit asks first; D-653: Comment and Edit on the paper; D-640: the fact panel's Valid through row and why its next check follows that day; D-637: fact sections
  "config": 100, // D-436: why the values in force live once per server process
  "instrumentation-client.ts": 2,
  "instrumentation.ts": 42,
  "lib": 30, // D-635: shared lanes for model calls; rules.ts: the rules every change follows
  "lib/actions": 890, // act inputs for the tests that run every act, moved out of a test file
  "lib/activity": 90, // D-655: why costs are read in the order written
  "lib/agent": 550, // D-652: Undo of adding files
  "lib/ai-gateway": 1040, // D-651: a draft holds the buyer's table; D-615: notes on the new invariant
  "lib/ask": 2290, // D-637: fact sections; D-653: word styles are never citations
  "lib/ask-notes": 33,
  "lib/attached": 72,
  "lib/auth": 95,
  "lib/backup": 70, // D-645: the rule for which safety copies stay
  "lib/chain": 234,
  "lib/changes": 93,
  "lib/comments": 170, // D-653: comment places read past word styles
  "lib/confidential": 97,
  "lib/crm": 324,
  "lib/decide": 275,
  "lib/deps": 30, // D-646: one D-NNN line on each of the two push checks
  "lib/design": 190, // D-653: where the token doc reads the colours and the sizes
  "lib/domain": 1210, // keptPerFile: one kept value for pages and API routes; D-655: what a read kept by revision may rely on
  "lib/draft": 1190, // D-651: a draft holds the buyer's table
  "lib/email": 49,
  "lib/evals": 590, // the drafting eval holds the age of the library's last-used dates
  "lib/evidence": 90, // D-637: fact sections
  "lib/exhibits": 274,
  "lib/export": 2110, // D-659: one fill for the client's name, and why an edited copy reads by it; D-653: the Style Template is the one source of TSI styles, how the templates follow it, the offered styles and the paper look
  "lib/extract": 2920, // D-651: when a table is one the buyer wants filled in; D-652: a removed file writes no rows; the list frame keeps no row a view reads; the lessons read keeps every Undo
  "lib/facts": 820, // D-640: valid-through days on facts and the license facts a licensing matrix makes; D-637: fact sections
  "lib/feedback": 42,
  "lib/format": 85,
  "lib/forms": 95,
  "lib/freshness": 8,
  "lib/go-no-go": 116,
  "lib/governance": 314, // D-615: approver note read at call time; D-622: which words claim a certificate
  "lib/ingest": 1620, // D-651: the geometry rules for reading a table in a PDF; D-652: Undo of adding files and its rules
  "lib/insights": 277,
  "lib/intake": 195,
  "lib/keys": 45,
  "lib/library": 2870, // why background work waits for a quiet server; a match that hides an answer must hold now, also right after an Undo; the Inbox count is shared by pages and the shell; D-639: the shared way back for an added entry and a document press, and every table a bid uses it through; D-640: factDueAt, the due day of a fact with a valid-through day; D-638: Word documents read again; D-627: one grouping for the bid list and its cards; D-626: read an added proposal again; D-630: what the one sent-versions reader reads; zoom-out step 5: the final the team submitted (pairs it with what was sent); one RFP is one From RFPs row, and its bid: links resolve to it
  "lib/log": 130, // Part moved here from lib/shell
  "lib/measures": 62, // zoom-out step 5: one pairing for finals
  "lib/media": 60,
  "lib/outcomes": 220,
  "lib/people": 349, // D-614: notes on the new invariant
  "lib/policy": 61,
  "lib/portals": 171,
  "lib/proc": 20,
  "lib/radar": 51,
  "lib/response": 229, // D-613: notes on the new invariant
  "lib/retention": 34,
  "lib/retrieve": 1060, // D-639: how a resume name is read; D-638: library Word tables as stored tables; D-614: notes on the new invariant
  "lib/review": 1547, // D-613 and D-614: notes on the new invariants
  "lib/rfp": 1450, // D-659: when a text names the client, one rule moved here from the Library; D-652: Undo of adding files
  "lib/settings": 41,
  "lib/shell": 860, // the rail's acts are shared by pages and the shell; D-436: why process-wide values live on globalThis
  "lib/text": 380, // D-653: the general style mark and the word-style mark; D-463: table-spans.ts, the one reader and writer of merged-cell marks
  "lib/time": 110, // D-436: the team zone lives once per server process
  "lib/today": 360, // why the acts never read an answer's words; zoom-out step 5: the final the team submitted
  "lib/tour": 161,
  "lib/tsi": 35,
  "lib/walk": 24,
  "lib/write": 1030, // D-628: the rule for a source a person cites
  "proxy.ts": 23,
  "test": 22,
};
