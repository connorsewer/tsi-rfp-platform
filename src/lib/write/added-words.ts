import { clip } from "@/lib/text/clip";

/**
 * D-421. The review line a person's added words wait on, written and read back here alone. A leaf, so the
 * answer's page can read it without the act's imports.
 */

const REVIEW = /^Expert review: confirm the words (.+?) added through Ask, which no source holds: “([\s\S]+)”$/;

/** The review the version waits for, in the record's words. */
export const reviewFor = (name: string, words: string) => `Expert review: confirm the words ${name} added through Ask, which no source holds: “${clip(words.replace(/\s+/g, " ").trim(), 200)}”`;

/** The words people added through Ask that an answer's reviews still wait on, read back from `reviewFor`'s lines. */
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
