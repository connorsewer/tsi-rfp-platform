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
  if (dashed && !dashed[1].includes(".")) return { prefix: prefixWords(dashed[1].trim()), question: dashed[2] };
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
export function openingOf(text: string | null | undefined): string | null {
  if (!text) return null;
  // A graphic is its own line (D-233); one the 400-character read cut short has no closing brackets.
  const flat = snippetText(text.replace(/\[\[figure:[^\]\n]*(?:\]\])?/g, " "));
  if (!flat) return null;
  if (flat.length <= OPENING_MAX) return flat;
  const cut = flat.slice(0, OPENING_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > OPENING_MAX * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

export type TrustGroup = "approved" | "review" | "unreviewed" | "stale" | "reference" | "retired";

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
