import { appHref, parseAnswer, type Block, type Inline } from "@/lib/ask/markdown";
import { note } from "@/lib/actions/refusals";
import { MAX_RETRIES } from "@/lib/ask/retry";
import type { MySpend } from "@/lib/ask/spend";
import type { FailedWrote } from "@/lib/ask/undo";
import type { Part, ShownTurn } from "./use-ask";
import { isTool, toolName, type ToolPart } from "./work-line";
import { DAY_MS } from "@/lib/time/day";

/**
 * What a turn says in words, for the panel's one polite live
 * region and for the line under a turn that ended: a screen reader hears each finished paragraph
 * once, as it finishes, and then how the turn ended, every ending included. Pure, so it's tested
 * without a browser.
 */

const NO_IDS: ReadonlySet<string> = new Set();

const inlineText = (c: Inline[]): string => c.map((i) => (i.t === "text" || i.t === "code" ? i.v : i.t === "cite" ? "" : inlineText(i.c))).join("");
const blockText = (b: Block): string => ("v" in b ? b.v : "items" in b ? b.items.map(inlineText).join("; ") : inlineText(b.c));

/** A paragraph of Ask's markdown as a screen reader should hear it: the words, no marks, no citation markers. */
export function plainText(markdown: string): string {
  return parseAnswer(markdown, NO_IDS).map(blockText).join(" ").replace(/\s+/g, " ").trim();
}

/** The turn's finished paragraphs in order, with a clarifying question or a card as one more. The paragraph still being written waits until it ends. */
export function paragraphs(parts: Part[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    if (p.type === "text") {
      const chunks = p.text.split(/\n[ \t]*\n/);
      if ("state" in p && p.state === "streaming") chunks.pop();
      for (const c of chunks) {
        const said = plainText(c);
        if (said) out.push(said);
      }
    } else if (isTool(p) && toolName(p as ToolPart) === "ask_clarify") {
      const o = (p as ToolPart).output as { ok?: boolean; asked?: unknown } | undefined;
      if (o?.ok && typeof o.asked === "string" && o.asked.trim()) out.push(o.asked.trim());
    } else if (isTool(p)) {
      const card = cardSays(p as ToolPart);
      if (card) out.push(`A card for you: ${card.replace(/\.?$/, ".")}`);
      const proposed = proposedFor(p as ToolPart);
      if (proposed) out.push(`New words for ${proposed} wait for you to read.`);
    }
  }
  return out;
}

/** The sentence on a card an act tool made, as Ask was given it; null for any other tool. */
export function cardSays(p: ToolPart): string | null {
  const card = (p.output as { ok?: boolean; card?: { says?: unknown } } | undefined)?.card;
  if (!p.output?.ok || !card) return null;
  const says = typeof card.says === "string" ? card.says : (card.says as { text?: unknown } | null)?.text;
  return typeof says === "string" && says.trim() ? says.trim() : null;
}

/** The answer an act proposed new words for, as the page names it; null for any other tool. */
export function proposedFor(p: ToolPart): string | null {
  const proposed = (p.output as { ok?: boolean; proposed?: { label?: unknown } } | undefined)?.proposed;
  return p.output?.ok && typeof proposed?.label === "string" ? proposed.label : null;
}

/** "Signet is paused until tomorrow" for a day allowance (a super admin's, D-207); for a week's, until the day it comes back: Monday, or tomorrow when that is Sunday night. */
export function pausedWords(spend: Pick<MySpend, "resets_at" | "period">, zone: string, now: Date = new Date()): string {
  if (spend.period === "day") return "Signet is paused until tomorrow.";
  const reset = new Date(spend.resets_at);
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: zone });
  return `Signet is paused until ${day(reset) === day(new Date(now.getTime() + DAY_MS)) ? "tomorrow" : reset.toLocaleDateString("en-US", { weekday: "long", timeZone: zone })}.`;
}

/** What a "Needs you" ending asks for, and where to go: the last page the turn linked or read, else the page the question was asked on. */
export function needsYou(turn: ShownTurn): { says: string; href: string | null; place: string } {
  let href: string | null = null;
  let place: string | null = null;
  for (const p of turn.parts) {
    if (!isTool(p)) continue;
    const t = p as ToolPart;
    if (t.state !== "output-available" || !t.output?.ok) continue;
    if (toolName(t) === "page_open" && typeof t.output.path === "string") [href, place] = [t.output.path, typeof t.output.page === "string" ? t.output.page : null];
    else if (toolName(t) === "page_read" && typeof t.output.path === "string") [href, place] = [t.output.path, typeof t.output.page === "string" ? t.output.page : null];
  }
  if (!href && turn.context?.path) [href, place] = [turn.context.path, turn.context.title ?? null];
  return { says: `${(turn.note?.trim() || "Signet needs you before it can go on").replace(/\.$/, "")}.`, href: href ? appHref(href) : null, place: place ?? "the page" };
}

/** The sentence after a failed turn's note, by what it wrote before it stopped. */
const FAILED_LEFT: Record<FailedWrote, string> = {
  nothing: "Nothing was changed.",
  undo: "What it did before it stopped stays; Undo this turn takes it back.",
  cards: "Its cards wait for you.",
  stays: "What it did before it stopped stays.",
};

/**
 * How a turn ended, in the words the panel shows under it: the sentence, and a quieter second
 * line when there is one. Null while it runs and for an answer that simply ended.
 */
export function endingWords(turn: ShownTurn, spend: MySpend | null, zone: string, now: Date = new Date()): { says: string; more?: string } | null {
  switch (turn.status) {
    case "stopped":
      return { says: "Stopped. Nothing after this point ran." };
    case "paused": {
      // Keep going carries the turn on to its next line, so the sentence says where it stands, not that it's done.
      if (turn.note?.startsWith("Paused at")) return { says: `This turn has used ${turn.note.match(/\$\d+(?:\.\d+)?/)?.[0] ?? "its limit"}. Keep going?` };
      const steps = turn.note?.match(/after (\d+) steps/)?.[1];
      return { says: steps ? `Signet has taken ${steps} steps on this. Keep going?` : "Signet paused here. Keep going?" };
    }
    case "over_allowance":
      // DESIGN's spend ring: the sentence at the allowance carries no dollars; the spend line has them.
      return { says: spend ? pausedWords(spend, zone, now) : note("over_allowance") };
    case "interrupted":
      return { says: "Interrupted by an update." };
    case "failed": {
      // What the turn left behind, as the server read it (`failedWrote`); said only once it is known.
      const said = (turn.note ?? "Signet could not finish this").replace(/\.?$/, ".");
      const left = turn.wrote ? FAILED_LEFT[turn.wrote] : null;
      return { says: left ? `${said} ${left}` : said, ...(turn.retries >= MAX_RETRIES ? { more: `Signet has tried this ${MAX_RETRIES} times. Ask it again in your own words.` } : {}) };
    }
    case "needs_you": {
      const go = needsYou(turn);
      return { says: go.says, more: go.href ? `It is on ${go.place}.` : undefined };
    }
    default:
      return null;
  }
}

/**
 * Everything a screen reader should hear for one turn so far, in order: its finished paragraphs,
 * then how it ended. The panel says only what is past the count it already said.
 */
export function heard(turn: ShownTurn, spend: MySpend | null, zone: string): string[] {
  const said = paragraphs(turn.parts);
  if (turn.status === "running") return said;
  const ending = endingWords(turn, spend, zone);
  if (ending) return [...said, [ending.says, ending.more].filter(Boolean).join(" ")];
  // Done: a clarifying question or a card waits for the person; anything else is a finished answer.
  const asked = turn.parts.some((p) => isTool(p) && toolName(p as ToolPart) === "ask_clarify" && (p as ToolPart).output?.ok);
  const carded = turn.parts.some((p) => isTool(p) && cardSays(p as ToolPart));
  const proposed = turn.parts.some((p) => isTool(p) && proposedFor(p as ToolPart));
  return [...said, asked ? "Signet is waiting for your answer." : carded ? "Nothing changes until you press the card." : proposed ? "Nothing changes until you accept the new words." : "Done."];
}

/**
 * The lines of `lines` not yet said, in order, counting each as `said` records it: a paragraph is
 * known by its words, so one the saved turn splits or joins differently from the stream is said once.
 * The same words twice in one turn are said twice. Records what it returns in `said`.
 */
export function unsaid(lines: readonly string[], said: Map<string, number>): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const line of lines) {
    const n = (seen.get(line) ?? 0) + 1;
    seen.set(line, n);
    if (n > (said.get(line) ?? 0)) {
      said.set(line, n);
      out.push(line);
    }
  }
  return out;
}
