import { createHash } from "node:crypto";
import { sameWordsKey } from "../word-tags";
import { ABBREVIATIONS } from "@/lib/text/rich";
import { clientAt } from "@/lib/rfp/client-name";
import { asClause } from "./clause";

/**
 * D-277. The proposal's lines a person writes on Draft › Proposal that come back from Word: the
 * executive summary and its lead sentence, the letter's "Dear …" and its body (D-414; before it, two
 * clauses, which an older copy still brings back), and the
 * closing page's headline and line. Each sits in a tagged control in the branded file, as an answer
 * does, so an edited copy proposes its new words on Changes from Word. The rest of the letter is
 * the template's own text or facts Signet reads from the RFP, the CRM and People, so it is edited
 * there (or finished in Word) and isn't read back.
 */
export const WORD_FIELDS = ["salutation", "letter_body", "outcome", "goal", "lead", "summary", "closing_headline", "closing_line"] as const;
export type WordField = (typeof WORD_FIELDS)[number];

export const isWordField = (k: string): k is WordField => (WORD_FIELDS as readonly string[]).includes(k);

/** What a person reads for each line, on Changes from Word and in the control's name in Word. */
export const WORD_FIELD_LABEL: Record<WordField, string> = {
  salutation: "Letter: Dear …",
  letter_body: "Letter",
  outcome: "Letter: what TSI will do",
  goal: "Letter: the client's goal",
  lead: "Executive summary: lead sentence",
  summary: "Executive summary",
  closing_headline: "Closing page: headline",
  closing_line: "Closing page: closing line",
};

/** The client-name placeholders answers carry from the library ([ClientName], [Client Name]). */
const CLIENT_TOKEN = /\[\s*client[\s_]*name\s*\]/gi;

/** Marks and opening quotes that can stand between a line's or sentence's start and its first word. */
const OPENERS = String.raw`(?:\[\[run:[^\]]*\]\]|[*_"“‘(])*`;
/** At the start of a line, after its style, heading or list mark, or at the start of a table cell or a line inside one. */
const LINE_START = new RegExp(String.raw`(?:^|\n|<br\s*/?>|(?:^|\n)[ \t]*\|(?:[^\n]*\|)?)[ \t]*(?:\[\[style:[^\]]*\]\][ \t]*)?(?:(?:[-*•]|\d+[.)]|#+)[ \t]+)*${OPENERS}$`);
/** After a sentence's stop, with the letters of the word before it. */
const AFTER_STOP = new RegExp(String.raw`(\p{L}*)[.!?](?:\[\[/run\]\]|[*_"”’)])*\s+${OPENERS}$`, "u");
const AFTER_THE = new RegExp(String.raw`\bthe\s+${OPENERS}$`, "i");

function startsSentence(before: string): boolean {
  if (LINE_START.test(before)) return true;
  const stop = AFTER_STOP.exec(before);
  if (!stop) return false;
  const word = stop[1].toLowerCase();
  // "U.S. [Client Name]" and "Inc. [Client Name]" are inside a sentence.
  return word.length !== 1 && !ABBREVIATIONS.has(word);
}

/**
 * D-659. Words with their client-name placeholders filled as the name reads there: "the City", "The City"
 * where a sentence starts, and one "the" where the words already have it ("the [Client Name] team").
 * The file and the comparison with an edited copy both fill by this, so an unedited copy brings no change.
 */
export function withClient(text: string, client: string): string {
  const name = client.trim();
  if (!name) return text;
  return text.replace(CLIENT_TOKEN, (_token: string, at: number) => {
    const before = text.slice(0, at);
    if (AFTER_THE.test(before)) return clientAt(name, "header");
    return startsSentence(before) ? clientAt(name, "start") : name;
  });
}

/**
 * D-414. The reason a letter change carries when its words were typed in the letter outside the
 * Letter box: Changes from Word offers it as "Use as the letter body", and Accept all leaves it.
 */
export const LETTER_OUTSIDE = "Typed outside the Letter box. Nothing changes until you choose.";

/** A line's words as the file prints them: the letter's clauses as clauses, the summary with the client's short name. */
export function printedWords(field: WordField, value: string, short: string): string {
  const v = value.trim();
  if (field === "outcome" || field === "goal") return asClause(v);
  if (field === "summary" || field === "letter_body") return withClient(v, short).trim();
  return v;
}

/** A short fingerprint of a line's words, the same for words Word only re-spaced or curled. */
export const wordsHash = (text: string) => createHash("sha256").update(sameWordsKey(text)).digest("hex").slice(0, 12);

/** The change row's target: one RFP's line. */
export const fieldTarget = (rfp_id: string, field: WordField) => `${rfp_id}:${field}`;

export function fieldOfTarget(target_id: string): { rfp_id: string; field: WordField } | null {
  const at = target_id.lastIndexOf(":");
  const field = target_id.slice(at + 1);
  return at > 0 && isWordField(field) ? { rfp_id: target_id.slice(0, at), field } : null;
}
