import { headingOf } from "@/lib/text/rich";

/**
 * D-424. TSI's proposals start each part of a long answer with a TSI heading, never a bold
 * sentence. The drafter is told so (AI-TASK-009, `part_headings`); this is the net under that
 * rule, for the model's own words only. When two or more paragraphs open with a bold title, each
 * title becomes a Heading 1 line ("# ") over its paragraph. A person's typed or pasted words never
 * pass through here.
 */

/** "**Title.** words", "**Title**: words", "**Title:** words". The title ends in "." or ":", inside or after the bold. */
const RUN_IN = /^\*\*(?!\*)([^*\n]+?)([.:])?\*\*([.:])?[ \t]+(\S.*)$/;
/** A line that is only a bold title, with words on the next line: "**Title**" or "**Title:**". */
const BOLD_ONLY = /^\*\*(?!\*)([^*\n]+?):?\*\*:?[ \t]*$/;

/** A title has at most this many words; a longer bold opening is a sentence, not a title. */
const MAX_TITLE_WORDS = 8;

/** The heading line for a bold title, or null when the title would not read back as a heading. */
function titleLine(raw: string): string | null {
  const title = raw.trim().replace(/[.:]+$/, "").trim();
  if (!title || title.split(/\s+/).length > MAX_TITLE_WORDS || title.includes("[")) return null;
  const h = headingOf(`# ${title}`);
  return h && h.level === 1 && h.text === title ? `# ${title}` : null;
}

interface Found {
  /** The line index the title stands on. */
  at: number;
  heading: string;
  /** The words after the title on the same line, or null for a title on its own line. */
  rest: string | null;
}

function titlesIn(lines: string[]): { found: Found[]; unreadable: boolean } {
  const found: Found[] = [];
  let unreadable = false;
  lines.forEach((line, i) => {
    const run = RUN_IN.exec(line.trim());
    if (run && (run[2] || run[3])) {
      const heading = titleLine(run[1]);
      if (heading) found.push({ at: i, heading, rest: run[4] });
      else if (run[1].trim().split(/\s+/).length <= MAX_TITLE_WORDS) unreadable = true;
      return;
    }
    const only = BOLD_ONLY.exec(line.trim());
    const next = lines.slice(i + 1).find((l) => l.trim());
    // A bold line followed by words, not by a list, a table or another title.
    if (only && next && !/^\s*(?:[•|-]|\d{1,3}[.)]\s|\*\*|#)/.test(next)) {
      const heading = titleLine(only[1]);
      if (heading) found.push({ at: i, heading, rest: null });
      else unreadable = true;
    }
  });
  return { found, unreadable };
}

/** Whether the text holds a paragraph that opens with a bold title. */
export function hasBoldTitles(text: string): boolean {
  return titlesIn(text.replace(/\r\n?/g, "\n").split("\n")).found.length > 0;
}

/**
 * The model's words with bold titles made headings, and how many it made. Nothing changes unless
 * two or more paragraphs open with one and every one of them reads back as a heading, so an answer
 * never comes back half headings, half bold.
 */
export function boldTitlesToHeadings(text: string): { text: string; made: number } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const { found, unreadable } = titlesIn(lines);
  if (found.length < 2 || unreadable) return { text, made: 0 };
  const byLine = new Map(found.map((f) => [f.at, f] as const));
  const out: string[] = [];
  lines.forEach((line, i) => {
    const f = byLine.get(i);
    if (!f) {
      out.push(line);
      return;
    }
    if (out.length && out.at(-1)!.trim()) out.push("");
    out.push(f.heading, "");
    if (f.rest) out.push(f.rest);
  });
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, ""), made: found.length };
}

/** D-514. Below this many characters of words, an answer reads as one paragraph: no headings. */
export const SHORT_ANSWER_CHARS = 600;

/**
 * D-514 (Nikki's grades): a short answer never carries headings. The net under the drafting rule,
 * for the model's own words only: when the words outside heading lines run under
 * SHORT_ANSWER_CHARS, each heading line goes and its paragraphs stay.
 */
export function withoutShortHeadings(text: string): { text: string; dropped: number } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const isHeading = (l: string) => /^#{1,3} \S/.test(l.trim());
  const headings = lines.filter(isHeading).length;
  if (!headings) return { text, dropped: 0 };
  const words = lines.filter((l) => !isHeading(l)).join(" ").replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
  if (words.length >= SHORT_ANSWER_CHARS) return { text, dropped: 0 };
  return { text: lines.filter((l) => !isHeading(l)).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, ""), dropped: headings };
}
