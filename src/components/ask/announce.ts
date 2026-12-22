import { appHref, parseAnswer, type Block, type Inline } from "@/lib/ask/markdown";
import { note } from "@/lib/actions/refusals";
import { MAX_RETRIES } from "@/lib/ask/retry";
import type { MySpend } from "@/lib/ask/spend";
import type { FailedWrote } from "@/lib/ask/undo";
import type { Part, ShownTurn } from "./use-ask";
import { isTool, toolName, type ToolPart } from "./work-line";
import { DAY_MS } from "@/lib/time/day";

/** What a turn says in words, for the panel's live region and the ending line. Pure, so it's tested without a browser. */

const NO_IDS: ReadonlySet<string> = new Set();

const inlineText = (c: Inline[]): string => c.map((i) => (i.t === "text" || i.t === "code" ? i.v : i.t === "cite" ? "" : inlineText(i.c))).join("");
const blockText = (b: Block): string => ("v" in b ? b.v : "items" in b ? b.items.map(inlineText).join("; ") : inlineText(b.c));

/** No marks, no citation markers. */
export function plainText(markdown: string): string {
  return parseAnswer(markdown, NO_IDS).map(blockText).join(" ").replace(/\s+/g, " ").trim();
}

/** The paragraph still being written waits until it ends. */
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

export function cardSays(p: ToolPart): string | null {
  const card = (p.output as { ok?: boolean; card?: { says?: unknown } } | undefined)?.card;
  if (!p.output?.ok || !card) return null;
  const says = typeof card.says === "string" ? card.says : (card.says as { text?: unknown } | null)?.text;
  return typeof says === "string" && says.trim() ? says.trim() : null;
}

export function proposedFor(p: ToolPart): string | null {
  const proposed = (p.output as { ok?: boolean; proposed?: { label?: unknown } } | undefined)?.proposed;
  return p.output?.ok && typeof proposed?.label === "string" ? proposed.label : null;
}

/** D-207: a day allowance comes back tomorrow; a week's on Monday, or tomorrow when that is Sunday night. */
export function pausedWords(spend: Pick<MySpend, "resets_at" | "period">, zone: string, now: Date = new Date()): string {
  if (spend.period === "day") return "Signet is paused until tomorrow.";
  const reset = new Date(spend.resets_at);
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: zone });
  return `Signet is paused until ${day(reset) === day(new Date(now.getTime() + DAY_MS)) ? "tomorrow" : reset.toLocaleDateString("en-US", { weekday: "long", timeZone: zone })}.`;
}

/** The last page the turn linked or read, else the page the question was asked on. */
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

const FAILED_LEFT: Record<FailedWrote, string> = {
  nothing: "Nothing was changed.",
  undo: "What it did before it stopped stays; Undo this turn takes it back.",
  cards: "Its cards wait for you.",
  stays: "What it did before it stopped stays.",
};

/** Null while it runs and for an answer that simply ended. */
export function endingWords(turn: ShownTurn, spend: MySpend | null, zone: string, now: Date = new Date()): { says: string; more?: string } | null {
  switch (turn.status) {
    case "stopped":
      return { says: "Stopped. Nothing after this point ran." };
    case "paused": {
      // Keep going carries the turn on, so the sentence says where it stands, not that it's done.
      if (turn.note?.startsWith("Paused at")) return { says: `This turn has used ${turn.note.match(/\$\d+(?:\.\d+)?/)?.[0] ?? "its limit"}. Keep going?` };
      const steps = turn.note?.match(/after (\d+) steps/)?.[1];
      return { says: steps ? `Signet has taken ${steps} steps on this. Keep going?` : "Signet paused here. Keep going?" };
    }
    case "over_allowance":
      // DESIGN's spend ring: no dollars here; the spend line has them.
      return { says: spend ? pausedWords(spend, zone, now) : note("over_allowance") };
    case "interrupted":
      return { says: "Interrupted by an update." };
    case "failed": {
      // Said only once `failedWrote` is known.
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

export function heard(turn: ShownTurn, spend: MySpend | null, zone: string): string[] {
  const said = paragraphs(turn.parts);
  if (turn.status === "running") return said;
  const ending = endingWords(turn, spend, zone);
  if (ending) return [...said, [ending.says, ending.more].filter(Boolean).join(" ")];
  const asked = turn.parts.some((p) => isTool(p) && toolName(p as ToolPart) === "ask_clarify" && (p as ToolPart).output?.ok);
  const carded = turn.parts.some((p) => isTool(p) && cardSays(p as ToolPart));
  const proposed = turn.parts.some((p) => isTool(p) && proposedFor(p as ToolPart));
  return [...said, asked ? "Signet is waiting for your answer." : carded ? "Nothing changes until you press the card." : proposed ? "Nothing changes until you accept the new words." : "Done."];
}

/** Known by words, so a paragraph the saved turn splits differently from the stream is said once. Records into `said`. */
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
