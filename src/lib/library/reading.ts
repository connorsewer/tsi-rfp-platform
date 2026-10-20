import { snippetText } from "@/lib/text/rich";

/**
 * D-258. The Entries reading list: how a row splits its title, what of the answer it shows, and
 * which trust group it sits under. Pure, so the page, the tests and the load step share it.
 */

/** Two lines of the answer at the list's width, cut at a word. */
export const OPENING_MAX = 180;

/** Enough of the stored text to fill OPENING_MAX once spaces and line breaks are folded. */
export const OPENING_READ = 400;

/**
 * Responsive titles carry the bid's area as a prefix ("General - …", "TSI CANADA - …", "ARM …").
 * The list shows it as a quiet label before the question; the stored title never changes.
 */
export function titleParts(title: string): { prefix: string | null; question: string } {
  const t = title.replace(/\s+/g, " ").trim();
  const dashed = /^([A-Za-z][A-Za-z /&]{1,24}?)\s+-\s+(.+)$/.exec(t);
  if (dashed && !dashed[1].includes(".")) {
    const prefix = prefixWords(dashed[1].trim());
    // "General" is on most imported titles and says nothing; it comes off the question but isn't shown.
    return { prefix: prefix === "General" ? null : prefix, question: dashed[2] };
  }
  const arm = /^ARM\s+(?!-)(.+)$/.exec(t);
  if (arm) return { prefix: "ARM", question: arm[1] };
  return { prefix: null, question: t };
}

const PREFIX_WORDS: Record<string, string> = { "TSI CANADA": "TSI Canada", CXBPO: "CX/BPO", ARM: "ARM", TSI: "TSI" };

/** "GENERAL" reads as "General"; a prefix someone typed in mixed case stays as typed. */
function prefixWords(p: string): string {
  const known = PREFIX_WORDS[p.toUpperCase()];
  if (known) return known;
  if (p !== p.toUpperCase()) return p;
  return p.charAt(0) + p.slice(1).toLowerCase();
}

/**
 * The first words of an answer on one line, cut at a word with an ellipsis when there is more. The
 * marks come off as a search snippet's do (no **bold** stars, bullets or placed graphics); the load
 * reads only the body's first OPENING_READ characters, so a graphic's line cut short there goes too.
 */
export function openingOf(text: string | null | undefined, title?: string): string | null {
  if (!text) return null;
  // A graphic is its own line (D-233); one the 400-character read cut short has no closing brackets.
  const flat = snippetText(withHeading(text.replace(/\[\[figure:[^\]\n]*(?:\]\])?/g, " "), title));
  if (!flat) return null;
  if (flat.length <= OPENING_MAX) return flat;
  const cut = flat.slice(0, OPENING_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > OPENING_MAX * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Many answers open with a short heading line ("Payment Collection and Processing"). One that
 * repeats the question goes; another keeps its own sentence, so it doesn't run into the answer.
 */
function withHeading(text: string, title?: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trim());
  if (at < 0) return text;
  const head = snippetText(lines[at]);
  const rest = lines.slice(at + 1).join("\n");
  // A heading is short words alone on their line: no sentence end, no label with a value ("Address: 500 …"), no figures.
  if (!rest.trim() || head.length > 70 || head.split(" ").length > 9 || /[.!?:;]|\d/.test(head)) return text;
  const h = words(head);
  const q = title ? words(titleParts(title).question) : "";
  // Whole words only: "Art" isn't in "Describe your parts suppliers".
  if (h && q && (` ${q} `.includes(` ${h} `) || ` ${h} `.includes(` ${q} `))) return rest;
  return `${head}.\n${rest}`;
}

export type TrustGroup = "approved" | "review" | "unreviewed" | "stale" | "reference" | "retired";

/** Usage sorts and search read best flat, in their own order (study recommendation C). */
export const groupsUnder = (sort: string, searching: boolean): boolean => !searching && sort !== "used" && sort !== "recent";

/** The order groups read in: what can be used first, then what is on its way, then the rest. */
export const TRUST_GROUPS: readonly TrustGroup[] = ["approved", "review", "unreviewed", "stale", "reference", "retired"];

export const TRUST_GROUP_LABELS: Record<TrustGroup, string> = {
  approved: "Approved",
  review: "In review",
  unreviewed: "Unreviewed",
  stale: "Stale",
  reference: "Reference only and one opportunity",
  retired: "Retired",
};

export function trustGroup(trust: string): TrustGroup {
  switch (trust) {
    case "approved_trusted":
    case "approved_with_conditions":
      return "approved";
    case "review_needed":
      return "review";
    case "stale":
      return "stale";
    case "reference_only":
    case "opportunity_specific":
      return "reference";
    case "superseded":
    case "archived":
    case "rejected":
      return "retired";
    default:
      return "unreviewed";
  }
}

/** Rows in group order, each group keeping the order it came in (the chosen sort). */
export function groupByTrust<T extends { trust: string }>(rows: readonly T[]): { group: TrustGroup; rows: T[] }[] {
  const by = new Map<TrustGroup, T[]>();
  for (const r of rows) {
    const g = trustGroup(r.trust);
    const list = by.get(g);
    if (list) list.push(r);
    else by.set(g, [r]);
  }
  return TRUST_GROUPS.filter((g) => by.has(g)).map((g) => ({ group: g, rows: by.get(g)! }));
}

/**
 * The Library's row order (D-258): sorted rows as they are, or in trust-group order when the reading
 * list groups them. The list, j and k, and the entry page's Previous and Next all follow it.
 */
export function inViewOrder<T extends { trust: string }>(sorted: T[], grouped: boolean): T[] {
  return grouped ? groupByTrust(sorted).flatMap((g) => g.rows) : sorted;
}

/**
 * Where in a cleanup list an entry was opened from (list-place.ts): the list, the row's place and the
 * row after it, and the order the person saw it in (the sort, and whether the reading list grouped it by trust).
 */
export interface ListContext {
  list: string;
  at?: number;
  sort?: string | null;
  grouped?: boolean;
  /** The entry after it then: Next once a settle has moved this one (a review re-sorts it). */
  next?: string | null;
}

/**
 * An entry's page, carrying the Library search it was opened from so the page marks those words,
 * and the cleanup list, so the page can step to the next entry on it.
 */
export function entryHref(id: string, words: readonly string[] = [], from?: ListContext | null): string {
  const qs = new URLSearchParams();
  if (words.length) qs.set("q", words.join(" "));
  if (from) {
    qs.set("list", from.list);
    if (from.at !== undefined) qs.set("at", String(from.at));
    if (from.sort) qs.set("sort", from.sort);
    if (from.grouped) qs.set("g", "1");
    if (from.next) qs.set("n", from.next);
  }
  const s = qs.toString().replace(/\+/g, "%20");
  return `/content/${id}${s ? `?${s}` : ""}`;
}
