import { and, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { notPractice } from "@/lib/tour/practice-scope";
import { rfpShortName } from "@/lib/rfp/short-name";
import { encode } from "@/lib/tsi/governance-map";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { searchLibrary } from "@/lib/library/search";
import { compareActs, type Act } from "@/lib/today/acts";
import { matchesQuery, type PaletteEntry } from "./palette-entries";
import { DONE_STATES, states } from "@/lib/rfp/lifecycle";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";

export { goToEntries, matchesQuery, type PaletteEntry } from "./palette-entries";

/**
 * WO-UI-20, audit T-11. What ⌘K finds (IA.md Command palette): your open acts, Go to, RFPs,
 * questions (in this RFP, or in any RFP: "sgi 4.01"), answers by their text, library entries by
 * full text, and the page's own acts (registered on the client). Every lookup is local SQL or
 * the library's FTS index: no model is called as you type.
 */

export interface PaletteResults {
  rfps: PaletteEntry[];
  requirements: PaletteEntry[];
  /** "rfp" when the questions are the current RFP's; "all" when they come from any RFP. */
  requirementsScope?: "rfp" | "all";
  answers?: PaletteEntry[];
  library: PaletteEntry[];
  acts?: PaletteEntry[];
}

/** A requirement label as typed: "4.01", "3", "C.2.1", "12a". */
const LABEL = /^(?:[a-z]\.)?\d+(?:\.\d+)*[a-z]?$/i;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const likeAny = (q: string) => `%${escapeLike(q)}%`;

/** Library items that shouldn't be offered as something to open by default. */

export function searchPalette(db: Db, input: { query: string; rfpId?: string | null; acts?: Act[] }): PaletteResults {
  const q = input.query.trim();
  const acts = actEntries(db, input.acts ?? [], q);

  // Empty query: your open acts and the newest RFPs still being worked. A search still finds every RFP.
  if (!q) {
    const recent = db.select().from(rfp_opportunities).where(and(notInArray(rfp_opportunities.lifecycle_state, states(DONE_STATES)), notPractice(rfp_opportunities.rfp_id))).orderBy(desc(rfp_opportunities.created_at)).limit(6).all();
    return { rfps: recent.map(rfpEntry), requirements: [], library: [], acts };
  }

  // Every word against the stored name, issuer and number, and the short name the app shows ("SGI RFP 26-26").
  // A name that starts with the query ranks first (audit 2 SH-02).
  const lower = q.toLowerCase();
  const rfps = db
    .select()
    .from(rfp_opportunities)
    .where(notPractice(rfp_opportunities.rfp_id))
    .orderBy(desc(rfp_opportunities.created_at))
    .all()
    .map((r) => ({ r, short: rfpShortName(r) }))
    .filter(({ r, short }) => matchesQuery(q, r.rfp_name, r.issuer_name, r.solicitation_number, short))
    .sort((a, b) => Number(startsWith(b, lower)) - Number(startsWith(a, lower)))
    .slice(0, 6)
    .map(({ r }) => r);

  const { requirements: reqs, scope } = findRequirements(db, q, input.rfpId ?? null);
  // A question whose own text matched is listed once, under Requirements.
  const listed = new Set(reqs.map((r) => r.href));

  return {
    rfps: rfps.map(rfpEntry),
    requirements: reqs,
    requirementsScope: scope,
    answers: q.length >= 3 ? findAnswers(db, q, input.rfpId ?? null).filter((a) => !listed.has(a.href)) : [],
    library: findLibrary(db, q),
    acts,
  };
}

const startsWith = ({ r, short }: { r: RfpRow; short: string }, lower: string) =>
  short.toLowerCase().startsWith(lower) || r.rfp_name.toLowerCase().startsWith(lower) || r.issuer_name.toLowerCase().startsWith(lower);

/** Your open acts in Today's order, filtered by every word of the query; waiting-on-others stays on Today. Five with no query, eight with one. */
function actEntries(db: Db, acts: Act[], q: string): PaletteEntry[] {
  const shown = acts.filter((a) => a.group !== "waiting");
  if (!shown.length) return [];
  const short = new Map(db.select().from(rfp_opportunities).all().map((r) => [r.rfp_id, rfpShortName(r)] as const));
  const where = (a: Act) => (a.rfpId && short.get(a.rfpId)) || a.objectLabel;
  return shown
    .filter((a) => matchesQuery(q, a.title, a.objectLabel, a.rfpName, where(a)))
    .sort(compareActs)
    .slice(0, q ? 8 : 5)
    .map((a) => ({ id: `todo:${a.id}`, label: a.title, detail: where(a), href: a.href }));
}

type RfpRow = typeof rfp_opportunities.$inferSelect;

/** D-132: practice RFPs are found only from inside one. */
const outsidePractice = (column: typeof requirements.rfp_id | typeof response_items.rfp_id, rfpId: string | null) => (rfpId ? or(notPractice(column), eq(column, rfpId)) : notPractice(column));

/**
 * Questions. Inside an RFP a plain query searches that RFP, labels that start with it first.
 * "sgi 4.01" (words that name an RFP, then a label) finds that RFP's 4.01 from anywhere; a bare
 * label or words outside an RFP search every RFP.
 */
function findRequirements(db: Db, q: string, rfpId: string | null): { requirements: PaletteEntry[]; scope: "rfp" | "all" } {
  const esc = sql`'\\'`;
  const words = q.split(/\s+/).filter(Boolean);
  const last = words.at(-1) ?? "";
  const label = LABEL.test(last) ? last : null;
  const rfpWords = label ? words.slice(0, -1) : [];
  const all = db.select().from(rfp_opportunities).all();
  const named = rfpWords.length ? all.filter((r) => matchesQuery(rfpWords.join(" "), r.rfp_name, r.issuer_name, r.solicitation_number, rfpShortName(r))) : [];
  const byId = new Map(all.map((r) => [r.rfp_id, r] as const));

  const scope: "rfp" | "all" = rfpId && named.length === 0 ? "rfp" : "all";
  const inRfps = scope === "rfp" ? [rfpId!] : named.length ? named.map((r) => r.rfp_id) : null;
  const text = scope === "rfp" || !label ? q : label;
  const pattern = likeAny(text);
  // A label query matches labels only once it names an RFP or stands alone; words search the text too.
  const match =
    label && (named.length || scope === "all")
      ? sql`${requirements.source_label} like ${`${escapeLike(label)}%`} escape ${esc}`
      : or(sql`${requirements.source_label} like ${pattern} escape ${esc}`, sql`${requirements.requirement_text} like ${pattern} escape ${esc}`);
  if (scope === "all" && !label && q.length < 3) return { requirements: [], scope };

  const rows = db
    .select({ id: requirements.requirement_id, label: requirements.source_label, text: requirements.requirement_text, rfp_id: requirements.rfp_id })
    .from(requirements)
    // A question a person removed (src/lib/extract/edit.ts) isn't offered.
    .where(and(inRfps ? and(inArray(requirements.rfp_id, inRfps), match) : match, sql`${requirements.status} <> 'not_applicable'`, outsidePractice(requirements.rfp_id, rfpId)))
    // "4.01" should find 4.01 before 14.01, so labels that start with the query sort first.
    .orderBy(sql`case when ${requirements.source_label} like ${`${escapeLike(text)}%`} escape ${esc} then 0 else 1 end`, requirements.ordinal)
    .limit(8)
    .all();

  return {
    scope,
    requirements: rows.map((r) => {
      const rfp = byId.get(r.rfp_id);
      return {
        id: `req:${r.id}`,
        label: clip(r.text, 90),
        detail: scope === "rfp" ? (r.label ?? undefined) : [rfp ? rfpShortName(rfp) : null, r.label].filter(Boolean).join(" "),
        href: `/rfps/${r.rfp_id}/drafting?requirement=${r.id}`,
      };
    }),
  };
}

/** Answers whose current version contains the query, in this RFP or in any. */
function findAnswers(db: Db, q: string, rfpId: string | null): PaletteEntry[] {
  const esc = sql`'\\'`;
  const latest = sql`${response_items.version} = (select max(r2.version) from response_items r2 where r2.requirement_id = ${response_items.requirement_id})`;
  const rows = db
    .select({ id: response_items.requirement_id, rfp_id: response_items.rfp_id, label: requirements.source_label, text: requirements.requirement_text })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(latest, sql`${response_items.response_text} like ${likeAny(q)} escape ${esc}`, rfpId ? eq(response_items.rfp_id, rfpId) : outsidePractice(response_items.rfp_id, null)))
    .orderBy(requirements.ordinal)
    .limit(6)
    .all();
  const names = new Map<string, RfpRow>();
  for (const r of rows) {
    if (!names.has(r.rfp_id)) {
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, r.rfp_id)).get();
      if (rfp) names.set(r.rfp_id, rfp);
    }
  }
  return rows.map((r) => {
    const rfp = names.get(r.rfp_id);
    return {
      id: `ans:${r.id}`,
      label: clip(r.text, 90),
      detail: rfpId ? (r.label ?? undefined) : [rfp ? rfpShortName(rfp) : null, r.label].filter(Boolean).join(" "),
      href: `/rfps/${r.rfp_id}/drafting?requirement=${r.id}`,
    };
  });
}

/** Library entries by full text (title, tags and body, FTS5), then by title for anything the index lacks. Top 8. */
/** Words that ask rather than name ("what is our MFA policy"): left out of the palette's library search. */
const ASKING = new Set(["what", "whats", "is", "are", "our", "your", "we", "do", "does", "how", "i", "can", "the", "a", "an", "of", "for", "to", "in", "on", "and", "or", "with", "about", "have", "has", "any", "where", "who", "which", "tell", "me", "show"]);

/** The import's category prefixes ("GENERAL - ", "TSI Canada - ", "Pricing - "): a palette row names the entry, not its folder. */
const IMPORT_PREFIX = /^(?:(?:general|arm|tsi canada|pricing|healthcare|call center|higher education|vetvantage|cx\/?bpo|uas|debtnext)|[A-Z][A-Z0-9 /&]{1,24})\s+[-–]\s+/i;
export const entryName = (title: string) => {
  const name = title.replace(IMPORT_PREFIX, "");
  return name.length >= 8 ? name : title;
};

/**
 * Design audit B15: library hits ranked by the Library search's own scorer, on the words that name
 * something. Entries that hold every word come first and alone; when none does, the four closest
 * that hold some of them, so a question doesn't fill the list with entries that only share "what is".
 */
function findLibrary(db: Db, q: string): PaletteEntry[] {
  const esc = sql`'\\'`;
  const naming = q.split(/\s+/).filter((w) => w && !ASKING.has(w.toLowerCase().replace(/[^a-z0-9]/g, ""))).join(" ") || q;
  const hits = searchLibrary(db, naming, { limit: 24, snippets: 0 });
  const whole = hits.filter((h) => !h.near);
  const ranked = (whole.length ? whole : hits.slice(0, 4)).map((h) => h.id);
  const byText = ranked.length
    ? db
        .select({ id: content_items.content_item_id, title: content_items.title, trust: content_items.trust_status })
        .from(content_items)
        .where(and(inArray(content_items.content_item_id, ranked), notInArray(content_items.trust_status, [...RETIRED_TRUST])))
        .all()
        .sort((a, b) => ranked.indexOf(a.id) - ranked.indexOf(b.id))
    : [];
  const byTitle = db
    .select({ id: content_items.content_item_id, title: content_items.title, trust: content_items.trust_status })
    .from(content_items)
    .where(and(sql`${content_items.title} like ${likeAny(q)} escape ${esc}`, notInArray(content_items.trust_status, [...RETIRED_TRUST])))
    .orderBy(sql`${content_items.usage_count} desc nulls last`, content_items.title)
    .limit(8)
    .all();
  const seen = new Set<string>();
  return [...byText, ...byTitle]
    .filter((c) => !seen.has(c.id) && seen.add(c.id))
    .slice(0, 8)
    .map((c) => ({ id: `lib:${c.id}`, label: clip(entryName(c.title), 90), detail: encode("trust", c.trust).label, href: `/content/${c.id}` }));
}

function rfpEntry(r: RfpRow): PaletteEntry {
  return { id: `rfp:${r.rfp_id}`, label: rfpShortName(r), detail: r.solicitation_number ? r.issuer_name : undefined, href: `/rfps/${r.rfp_id}` };
}

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
};
