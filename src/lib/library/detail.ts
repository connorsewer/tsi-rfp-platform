import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, type GovernanceFlag, people, requirements, response_items, retrieval_snapshots, rfp_opportunities, source_references, verification_ledger } from "@/lib/domain/schema";
import { conditionsFromNote } from "./trust-decision";
import { notPractice } from "@/lib/tour/practice-scope";
import type { FamilyMark } from "./families";
import { textHash, type FactsCheckMark } from "./facts-check";
import { neverSetOf, type NeverSet } from "./never-set";
import { NEVER } from "./keeping-terms";

/**
 * WO-UI-11. Everything the content detail page shows, in one read. Tabs are cheap
 * enough to load together (an item sits in a handful of snapshots at most).
 */

export type ContentItem = typeof content_items.$inferSelect;
export type LedgerRow = typeof verification_ledger.$inferSelect;
export type SourceRow = typeof source_references.$inferSelect;

export interface UsageRow {
  retrieval_snapshot_id: string;
  rfp_id: string;
  rfp: { rfp_name: string; issuer_name: string; solicitation_number: string | null } | null;
  requirement_label: string | null;
  requirement_text: string | null;
  /** Cited by a claim in the answer drafted from this snapshot, or only in the frozen set. */
  cited: boolean;
  /** The answer changed after it was drafted (a person edited it). Null when there's no answer yet. */
  edited: boolean | null;
  rank: number | null;
  at: string;
}

export interface ContentDetail {
  item: ContentItem;
  ledger: LedgerRow[];
  sources: SourceRow[];
  usage: UsageRow[];
  /** person_id to name, for owner and approver ids that are uuids. */
  roster: Map<string, string>;
  people: Array<{ id: string; name: string; department: string | null }>;
  /** Conditions from `usage_conditions`, else from the latest "approve with conditions" note. */
  conditions: string | null;
  /** What the refine pass (D-027) found about this item, with the other items' titles. */
  refine: RefineNotes | null;
  /** D-576. Who chose Never for the entry, and when; null when it is on a cycle. */
  neverSet: NeverSet | null;
}

export interface RefineNotes {
  quality: string[];
  duplicate_of: { id: string; title: string } | null;
  variants: Array<{ id: string; title: string }>;
  conflicts: Array<{ id: string; title: string; probability: number }>;
  /** D-048: the answer family this one belongs to. `main` is null on the main answer itself. */
  family: { main: { id: string; title: string } | null; size: number; others: Array<{ id: string; title: string }> } | null;
  /** D-048: registry flags on this answer's current text. */
  facts: GovernanceFlag[];
}

function refineNotes(db: Db, item: ContentItem): RefineNotes | null {
  const meta = item.metadata as { refine?: { quality?: string[]; duplicate_of?: string; variants?: string[]; conflicts_with?: Array<{ id: string; probability: number }> }; family?: FamilyMark; facts_check?: FactsCheckMark } | null;
  const r = meta?.refine ?? {};
  const fam = meta?.family;
  const facts = meta?.facts_check && meta.facts_check.text_hash === textHash(item.content_text_or_reference ?? "") ? meta.facts_check.flags : [];
  const main = fam && fam.main_id !== item.content_item_id ? fam.main_id : null;
  const others = fam
    ? db
        .select({ id: content_items.content_item_id })
        .from(content_items)
        .where(and(sql`json_extract(${content_items.metadata}, '$.family.main_id') = ${fam.main_id}`, sql`${content_items.content_item_id} <> ${item.content_item_id}`, sql`${content_items.content_item_id} <> ${fam.main_id}`))
        .limit(5)
        .all()
        .map((o) => o.id)
    : [];
  const ids = [r.duplicate_of, ...(r.variants ?? []), ...(r.conflicts_with ?? []).map((c) => c.id), main, ...others].filter((x): x is string => !!x);
  const titles = new Map(
    ids.length
      ? db.select({ id: content_items.content_item_id, title: content_items.title }).from(content_items).where(inArray(content_items.content_item_id, ids)).all().map((t) => [t.id, t.title])
      : [],
  );
  const notes: RefineNotes = {
    quality: r.quality ?? [],
    duplicate_of: r.duplicate_of && titles.has(r.duplicate_of) ? { id: r.duplicate_of, title: titles.get(r.duplicate_of)! } : null,
    variants: (r.variants ?? []).filter((v) => titles.has(v)).map((v) => ({ id: v, title: titles.get(v)! })),
    conflicts: (r.conflicts_with ?? []).filter((c) => titles.has(c.id)).map((c) => ({ id: c.id, title: titles.get(c.id)!, probability: c.probability })),
    family:
      fam && (!main || titles.has(main))
        ? { main: main ? { id: main, title: titles.get(main)! } : null, size: fam.size, others: others.filter((o) => titles.has(o)).map((o) => ({ id: o, title: titles.get(o)! })) }
        : null,
    facts,
  };
  return notes.quality.length || notes.duplicate_of || notes.variants.length || notes.conflicts.length || notes.family || notes.facts.length ? notes : null;
}

export function loadContentDetail(db: Db, content_item_id: string): ContentDetail | null {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  if (!item) return null;

  const ledger = db
    .select()
    .from(verification_ledger)
    .where(eq(verification_ledger.content_item_id, content_item_id))
    .orderBy(desc(verification_ledger.at))
    .all();

  const sources = db
    .select()
    .from(source_references)
    .where(and(eq(source_references.source_object_type, "content_item"), eq(source_references.source_object_id, content_item_id)))
    .all();

  const snapshots = db
    .select()
    .from(retrieval_snapshots)
    // A plain text test first, so only snapshots that mention the id are parsed.
    // D-132: where an entry was used never names a practice RFP.
    .where(and(sql`instr(${retrieval_snapshots.source_set}, ${content_item_id}) > 0 AND EXISTS (SELECT 1 FROM json_each(${retrieval_snapshots.source_set}) WHERE json_extract(value, '$.content_item_id') = ${content_item_id})`, notPractice(retrieval_snapshots.rfp_id)))
    .orderBy(desc(retrieval_snapshots.created_at))
    .all();

  const snapIds = snapshots.map((s) => s.retrieval_snapshot_id);
  const answers = snapIds.length ? db.select().from(response_items).where(inArray(response_items.retrieval_snapshot_id, snapIds)).all() : [];
  const reqIds = [...new Set(snapshots.map((s) => s.requirement_id))];
  const reqs = reqIds.length
    ? db.select({ id: requirements.requirement_id, label: requirements.source_label, text: requirements.requirement_text }).from(requirements).where(inArray(requirements.requirement_id, reqIds)).all()
    : [];
  const rfpIds = [...new Set(snapshots.map((s) => s.rfp_id))];
  const rfps = rfpIds.length
    ? db
        .select({ id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
        .from(rfp_opportunities)
        .where(inArray(rfp_opportunities.rfp_id, rfpIds))
        .all()
    : [];

  const usage: UsageRow[] = snapshots.map((s) => {
    const mine = answers.filter((a) => a.retrieval_snapshot_id === s.retrieval_snapshot_id).sort((a, b) => b.version - a.version);
    const latest = mine[0];
    const req = reqs.find((r) => r.id === s.requirement_id);
    const rfp = rfps.find((r) => r.id === s.rfp_id) ?? null;
    return {
      retrieval_snapshot_id: s.retrieval_snapshot_id,
      rfp_id: s.rfp_id,
      rfp,
      requirement_label: req?.label ?? null,
      requirement_text: req?.text ?? null,
      cited: mine.some((a) => a.claims.some((c) => c.source_ids.includes(content_item_id)) || a.source_content_item_ids.includes(content_item_id)),
      edited: latest ? latest.version > 1 || !!latest.edited_at : null,
      rank: s.source_set.find((e) => e.content_item_id === content_item_id)?.rank ?? null,
      at: latest?.created_at ?? s.created_at,
    };
  });

  const everyone = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const roster = new Map(everyone.map((p) => [p.id, p.name]));
  const lastConditional = ledger.find((l) => l.to_trust_status === "approved_with_conditions");
  const conditions = item.usage_conditions ?? (item.trust_status === "approved_with_conditions" ? conditionsFromNote(lastConditional?.note) : null);

  return { item, ledger, sources, usage, roster, people: everyone, conditions, refine: refineNotes(db, item), neverSet: item.review_cadence === NEVER ? neverSetOf(db, { kind: "entry", id: item.content_item_id }) : null };
}

/**
 * Wave 1 stand-in for `governance_rules` (content-detail.md "Must also review"): controlled
 * topics name the domain that signs off. Replace with the rules table when it lands.
 */
const CONTROLLED_TOPICS: Record<string, string> = {
  information_security: "Info security",
  compliance: "Compliance",
  legal: "Legal",
  pricing: "Pricing",
  attachments_and_certifications: "Compliance",
};

export function mustAlsoReview(domainTags: string[]): string[] {
  return [...new Set(domainTags.map((t) => CONTROLLED_TOPICS[t]).filter((v): v is string => !!v))];
}
