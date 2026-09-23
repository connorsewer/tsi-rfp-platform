import { and, desc, eq, notInArray, or, sql } from "drizzle-orm";
import { rfpShortName } from "@/components/rfp/short-name";
import { encode } from "@/components/tsi/governance-map";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { PaletteEntry } from "./palette-entries";

export { goToEntries, matchesQuery, type PaletteEntry } from "./palette-entries";

/**
 * WO-UI-20. What ⌘K finds (IA.md Command palette): Go to, RFPs, Requirements in the
 * current RFP, Library items (top 8), and the page's own acts (registered on the client).
 */

export interface PaletteResults {
  rfps: PaletteEntry[];
  requirements: PaletteEntry[];
  library: PaletteEntry[];
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const likeAny = (q: string) => `%${escapeLike(q)}%`;

/** Library items that shouldn't be offered as something to open by default. */
const HIDDEN_TRUST = ["archived", "rejected", "superseded"] as const;

export function searchPalette(db: Db, input: { query: string; rfpId?: string | null }): PaletteResults {
  const q = input.query.trim();

  // Empty query: the newest RFPs. Requirements and library need a query.
  if (!q) {
    const recent = db.select().from(rfp_opportunities).orderBy(desc(rfp_opportunities.created_at)).limit(6).all();
    return { rfps: recent.map(rfpEntry), requirements: [], library: [] };
  }

  const pattern = likeAny(q);
  const esc = sql`'\\'`;
  const rfps = db
    .select()
    .from(rfp_opportunities)
    .where(
      or(
        sql`${rfp_opportunities.rfp_name} like ${pattern} escape ${esc}`,
        sql`${rfp_opportunities.issuer_name} like ${pattern} escape ${esc}`,
        sql`${rfp_opportunities.solicitation_number} like ${pattern} escape ${esc}`,
      ),
    )
    .orderBy(desc(rfp_opportunities.created_at))
    .limit(6)
    .all();

  // "4.01" should find 4.01 before 14.01, so labels that start with the query sort first.
  const reqs = input.rfpId
    ? db
        .select({ id: requirements.requirement_id, label: requirements.source_label, text: requirements.requirement_text, rfp_id: requirements.rfp_id })
        .from(requirements)
        .where(
          and(
            eq(requirements.rfp_id, input.rfpId),
            or(sql`${requirements.source_label} like ${pattern} escape ${esc}`, sql`${requirements.requirement_text} like ${pattern} escape ${esc}`),
          ),
        )
        .orderBy(sql`case when ${requirements.source_label} like ${`${escapeLike(q)}%`} escape ${esc} then 0 else 1 end`, requirements.ordinal)
        .limit(8)
        .all()
    : [];

  const library = db
    .select({ id: content_items.content_item_id, title: content_items.title, trust: content_items.trust_status })
    .from(content_items)
    .where(and(sql`${content_items.title} like ${pattern} escape ${esc}`, notInArray(content_items.trust_status, [...HIDDEN_TRUST])))
    .orderBy(sql`${content_items.usage_count} desc nulls last`, content_items.title)
    .limit(8)
    .all();

  return {
    rfps: rfps.map(rfpEntry),
    requirements: reqs.map((r) => ({
      id: `req:${r.id}`,
      label: clip(r.text, 90),
      detail: r.label ?? undefined,
      href: `/rfps/${r.rfp_id}/drafting?requirement=${r.id}`,
    })),
    library: library.map((c) => ({ id: `lib:${c.id}`, label: clip(c.title, 90), detail: encode("trust", c.trust).label, href: `/content/${c.id}` })),
  };
}

function rfpEntry(r: typeof rfp_opportunities.$inferSelect): PaletteEntry {
  return { id: `rfp:${r.rfp_id}`, label: rfpShortName(r), detail: r.solicitation_number ? r.issuer_name : undefined, href: `/rfps/${r.rfp_id}` };
}

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
};
