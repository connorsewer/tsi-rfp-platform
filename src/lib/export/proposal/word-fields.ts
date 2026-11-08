import { createHash } from "node:crypto";
import { sameWordsKey } from "../word-tags";
import { shortNameAs } from "@/lib/rfp/client-short-name";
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
export const CLIENT_TOKEN = /\[\s*client[\s_]*name\s*\]/gi;

/** A token at the start of the text, of a sentence or of a line. */
const AT_START = /(?:^|[.!?]["”)]?\s+|\n\s*)$/;

/** D-415. The client-name placeholders filled as the client reads there: "the City", but "The City" at a sentence's start. */
export function withClient(text: string, client: string): string {
  const name = client.trim();
  if (!name) return text;
  return text.replace(CLIENT_TOKEN, (_m: string, at: number) => (AT_START.test(text.slice(0, at)) ? shortNameAs(name, "start") : name));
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
