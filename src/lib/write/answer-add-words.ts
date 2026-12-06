import { and, eq, inArray } from "drizzle-orm";
import type { ActionPreview, PersonOption } from "@/lib/actions/define";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { addedBlockedClaims, blockedClaimMessage } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import { currentResponse, nextVersionNumber } from "@/lib/domain/latest-version";
import { sme_questions } from "@/lib/domain/schema";
import { isChecking } from "@/lib/draft/check-answer";
import { answerVersion, versionOf } from "@/lib/draft/drafting-previews";
import { clip } from "@/lib/text/clip";
import { headingOf } from "@/lib/text/rich";
import { splitHeading, type AddedWords, type Words } from "./added-words";
import { rowNamer } from "@/lib/extract/row-name";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";

export { addedWordsIn, addedWordsOf, addedWordsOn, addedWordsShown, headingSaid, HEADING_CHARS, reviewFor, splitHeading, type AddedWords, type Words } from "./added-words";

/**
 * D-421. A writer's own words added to an answer from Ask's card. The drafter never writes a
 * commitment no source holds (D-420), so when the writer gives the words themselves, Ask words them
 * from the writer's message alone, and the writer presses. The words land as their own paragraph,
 * at the end of the answer or of one section the writer picks, with nothing else changed. They have no
 * source, so the checks mark them, and the answer marks them with who added them (D-540). No expert is asked on
 * their account: the writer asks one if they want to, and nothing approves them in bulk or takes them into the library.
 */

export interface AddWordsInput {
  rfp_id: string;
  requirement_id: string;
  version: number;
  words: string;
  place?: string | null;
}

/** The end of the answer, the card's quiet suggestion. */
export const AT_END = "end";
const SECTION = "section:";


/** A heading as the page shows it: no `#`, no bold marks. */
const headingText = (line: string) => (headingOf(line)?.text ?? "").replace(/\*\*|__/g, "").trim();

/** The answer's own headings, in order, by their line. */
export function headingsOf(text: string): { line: number; text: string }[] {
  return text
    .split(/\r?\n/)
    .map((l, line) => ({ line, l }))
    // The page's own reading of a heading (rich.ts), so a line it shows as words is never a section.
    .filter(({ l }) => headingOf(l))
    .map(({ line, l }) => ({ line, text: headingText(l) }))
    .filter((h) => h.text);
}

/** A heading at the level of the answer's first heading, or a top heading when it has none, with no bold marks. */
export function headingLine(text: string, heading: string): string {
  // Never bold: a heading's own style carries its weight (D-424, D-425).
  const own = text.split(/\r?\n/).find((l) => headingOf(l) && headingText(l));
  return `${own?.match(/^#{1,6}/)?.[0] ?? "#"} ${heading}`;
}

/** Where the words may go: the end of the answer, or the end of one section, by its heading. */
export function placeOptions(text: string): PersonOption[] {
  return [
    { value: AT_END, label: "At the end of the answer" },
    // The last section ends where the answer does, so it is not offered twice.
    ...headingsOf(text)
      .slice(0, -1)
      .map((h, i) => ({ value: `${SECTION}${i}`, label: `At the end of “${clip(h.text, 80)}”` })),
  ];
}

/** The answer's words with `words` as their own paragraph at `place`; everything else as it was. Null for a place the answer does not have. */
export function withWords(text: string, words: string | Words, place: string): string | null {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const w: Words = typeof words === "string" ? { heading: null, body: words.replace(/\s+/g, " ").trim(), why: null } : words;
  const paragraph = w.heading ? `${headingLine(text, w.heading)}${nl}${nl}${w.body}` : w.body;
  const lines = text.split(/\r?\n/);
  const atEnd = () => `${text.replace(/\s+$/, "")}${nl}${nl}${paragraph}`;
  if (place === AT_END) return atEnd();
  if (!place.startsWith(SECTION)) return null;
  const headings = headingsOf(text);
  const i = Number(place.slice(SECTION.length));
  if (!Number.isInteger(i) || !headings[i]) return null;
  const next = headings[i + 1];
  if (!next) return atEnd();
  // The section runs to the next heading; the words go after its last line that holds text.
  let last = next.line - 1;
  while (last > headings[i].line && !lines[last].trim()) last--;
  return [...lines.slice(0, last + 1), "", ...paragraph.split(nl), ...lines.slice(last + 1)].join(nl);
}

const OPEN_EXPERT = ["draft", "pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"] as const;

/** Why these words can't be added to this answer now, in the app's words, or the question and its newest answer. */
function addable(db: Db, i: AddWordsInput) {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const { q, a } = found;
  const newest = currentResponse(db, q.requirement_id)!;
  if (newest.response_item_id !== a.response_item_id) return refuse("invalid_input", `Version ${newest.version} of ${named(q)} was saved since. Read it first.`);
  if (a.status === "final") return refuse("invalid_input", `${named(q)} is final, so it stays as it is.`);
  // A rewrite still waiting does not block a person's own words (Nikki, #110): once these are in, it shows as from an older version, to redo or reject (D-422).
  if (isChecking(db, a.response_item_id)) return refuse("invalid_input", `The checks are still reading ${named(q)}. Add the words once they finish.`);
  const open = db
    .select({ id: sme_questions.sme_question_id })
    .from(sme_questions)
    .where(and(eq(sme_questions.requirement_id, q.requirement_id), inArray(sme_questions.status, [...OPEN_EXPERT])))
    .get();
  // D-129: the expert's reply becomes a source the answer can cite, so it may say this better.
  if (open) return refuse("invalid_input", `An expert question about ${named(q)} is still open. Wait for the reply, then revise the answer from it.`);
  const words = splitHeading(i.words);
  if (!words.body) return refuse("invalid_input", "Give the words to add.");
  return { q, a, words };
}

export function addWordsPreview(db: Db, i: AddWordsInput): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const found = addable(db, i);
  if ("ok" in found) return found;
  const { q, a, words } = found;
  const next = withWords(a.response_text, words, i.place ?? AT_END);
  const places = placeOptions(a.response_text);
  if (next === null) return refuse("invalid_input", `${named(q)} has no such section. Choose where the words go again.`);
  // D-086: words through Ask never carry a claim TSI cannot make.
  const blocked = addedBlockedClaims(a.response_text, next, certificationsForRfp(db, i.rfp_id));
  if (blocked.length) return refuse("blocked_claim", blockedClaimMessage(blocked));
  return {
    // The words stay out of the sentence: it is the app's, and a request in Today shows it.
    says: `Add your words to ${named(q)}, as version ${nextVersionNumber(db, a, a.version)}`,
    shows: { question: named(q), version: nextVersionNumber(db, a, a.version), words: words.body, ...(words.heading ? { heading: words.heading } : {}) },
    versions: answerVersion(q, a),
    // One place is no choice: the card says where they go. Several are asked, with none picked.
    offers: { place: places.length > 1 ? { options: places, suggested: AT_END } : { asked: false, told: "They go at the end of the answer." } },
  };
}

/** The new version's words and what its event records of the addition, checked again at the press. */
export function addWordsPlan(db: Db, i: AddWordsInput, name: string): { response_item_id: string; response_text: string; added: AddedWords; label: string; heading: string | null } | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const preview = addWordsPreview(db, i);
  if ("code" in preview) return preview;
  const found = addable(db, i);
  if ("ok" in found) return found;
  const next = withWords(found.a.response_text, found.words, i.place ?? AT_END)!;
  return { response_item_id: found.a.response_item_id, response_text: next, added: { by: name, words: found.words.body, heading: found.words.heading }, label: named(found.q), heading: found.words.heading };
}
