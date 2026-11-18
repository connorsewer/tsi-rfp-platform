import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { clip } from "@/lib/text/clip";
import { plainText } from "@/lib/text/rich";

/**
 * D-540 (amends D-421). Words a person added through Ask that no source holds. The edit's own event records them
 * (`response_item.edited`, metadata `added_words`), and they stay marked for as long as the answer still holds them.
 * No expert is asked on their account. Read back here alone, so the page, Approve clean and the library agree.
 * A leaf, so the answer's page can read it without the act's imports.
 */

/** What the edit's event records: who added the words (their name), the words, and the heading they went in under. */
export interface AddedWords {
  by: string;
  words: string;
  heading: string | null;
}

export type AddedMark = { by: string; words: string };

const fold = (s: string) => plainText(s).replace(/\s+/g, " ").trim();

const recorded = (m: unknown): AddedWords | null => {
  const a = (m as { added_words?: unknown } | null)?.added_words;
  return a && typeof a === "object" && typeof (a as AddedWords).words === "string" && typeof (a as AddedWords).by === "string" ? (a as AddedWords) : null;
};

/** Every addition recorded on the RFP's answers, by question, oldest first: one read for a whole list. */
export function addedWordsByQuestion(db: Db, rfp_id: string): Map<string, AddedWords[]> {
  const events = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.edited")))
    .orderBy(workflow_events.sequence)
    .all();
  const out = new Map<string, AddedWords[]>();
  for (const e of events) {
    const a = recorded(e.metadata);
    const q = (e.metadata as { requirement_id?: unknown }).requirement_id;
    if (!a || typeof q !== "string") continue;
    out.set(q, [...(out.get(q) ?? []), a]);
  }
  return out;
}

/**
 * The added words this version still holds, with who added them. A person who rewrites them with Edit answer has
 * made them their own sentence, so the mark goes. Versions written before D-540 carry them as a review line instead.
 */
export function addedWordsIn(
  version: { response_text: string; required_domain_reviews: readonly string[] },
  added: readonly AddedWords[],
): AddedMark[] {
  const text = fold(version.response_text);
  const seen = new Set<string>();
  const marks: AddedMark[] = [];
  for (const a of [...added, ...addedWordsOf(version.required_domain_reviews)]) {
    const words = a.words.trim();
    if (!words || seen.has(words) || !text.includes(fold(words))) continue;
    seen.add(words);
    marks.push({ by: a.by, words });
  }
  return marks;
}

/** One answer's added words, for a single read (the answer's page). */
export const addedWordsOn = (db: Db, version: { rfp_id: string; requirement_id: string; response_text: string; required_domain_reviews: readonly string[] }) =>
  addedWordsIn(version, addedWordsByQuestion(db, version.rfp_id).get(version.requirement_id) ?? []);

/** D-421, before D-540: the review line added words waited on. Still read for versions written then. */

const REVIEW = /^Expert review: confirm the words (.+?) added through Ask, which no source holds: “([\s\S]+)”$/;

/** The review line D-421 wrote. Nothing writes it since D-540; tests and old rows read it. */
export const reviewFor = (name: string, words: string) => `Expert review: confirm the words ${name} added through Ask, which no source holds: “${clip(words.replace(/\s+/g, " ").trim(), 200)}”`;

/** The words people added through Ask that an answer's old review lines name, read back from `reviewFor`'s lines. */
export function addedWordsOf(reviews: readonly string[]): Array<{ by: string; words: string; review: string }> {
  return reviews.flatMap((review) => {
    const m = REVIEW.exec(review);
    // A clipped quote still marks the words it holds.
    return m ? [{ by: m[1], words: m[2].replace(/…$/, "").trim(), review }] : [];
  });
}

/** D-422: the longest first line the words may carry as their own heading. */
export const HEADING_CHARS = 80;

/** What the writer's words hold: an optional short heading over the words themselves. */
export interface Words {
  heading: string | null;
  body: string;
  /** Why a first line shaped like a heading stays a sentence, for the card to say: too long, or no capital to start. */
  why: "long" | "lower" | null;
}

/** The most words a heading holds, so a sentence wrapped by hand stays a sentence (MAX_TITLE_WORDS). */
export const HEADING_WORDS = 8;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * D-422 (Nikki, 11-06: "add a section for sample reports"). A first line with no end mark, over more words, is the
 * words' heading. A line that ends in a full stop or other mark stays a sentence, so a sentence never turns into a heading.
 */
export function splitHeading(words: string): Words {
  const [first = "", ...rest] = words.trim().split(/\r?\n/);
  const body = oneLine(rest.join(" "));
  const head = oneLine(first.replace(/^#{1,6}\s+/, "").replace(/\*\*|__/g, ""));
  const sentence = (why: Words["why"]): Words => ({ heading: null, body: oneLine(words), why });
  if (!body || !head || /[.!?:;,]$/.test(head) || head.split(" ").length > HEADING_WORDS) return sentence(null);
  if (head.length > HEADING_CHARS) return sentence("long");
  // D-425: a heading starts with a capital letter; a line that does not reads as words.
  if (!/^\p{Lu}/u.test(head)) return sentence("lower");
  return { heading: head, body, why: null };
}

/**
 * D-422. What the card says, as the person types, about how their words' first line goes in: the same rule the
 * press runs (`splitHeading`), so the line never promises what the press will not do. Null when it says nothing.
 */
export function headingSaid(words: string): string | null {
  const w = splitHeading(words);
  if (w.heading) return `“${w.heading}” goes in as their heading.`;
  if (w.why === "long") return `Shorten the first line to ${HEADING_CHARS} characters or fewer to make it a heading.`;
  if (w.why === "lower") return "Start the heading with a capital letter to make it one.";
  return null;
}

/** D-422: for each card wording whose first line may be a heading, what the press will make of it now, as the person types. */
export function headingLines(wording: ReadonlyArray<{ name: string; value: string; heading?: true }> | null, worded: Readonly<Record<string, string>>): string[] {
  return (wording ?? []).flatMap((w) => {
    if (!w.heading) return [];
    const said = headingSaid(worded[w.name] ?? w.value);
    return said ? [said] : [];
  });
}
