import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, retrieval_snapshots, review_requests } from "@/lib/domain/schema";
import { inLossesOnly, outcomeSignals } from "@/lib/outcomes/signals";

/**
 * write-library-used.md (WO-UI-25). Every library item the RFP's current answers cite,
 * with its trust, who cites it, whether it changed since it was cited, and any open
 * review request. Read-only; sending for review lives in the page's action.
 */

export const APPROVED_TRUST = ["approved_trusted", "approved_with_conditions"] as const;
/** Out of circulation: the row still shows, because an answer still cites it. */
export const OUT_OF_CIRCULATION = ["superseded", "archived", "rejected"] as const;

export interface LibraryUsedRow {
  id: string;
  title: string;
  content_type: string;
  version: number;
  trust_status: string;
  domain_tags: string[];
  owner: string | null;
  owner_id: string | null;
  last_reviewed_at: string | null;
  usage_count: number | null;
  cited_by: Array<{ requirement_id: string; label: string }>;
  /** The item's hash differs from the one frozen in a citing answer's snapshot. */
  changed_since_cited: boolean;
  review: { due_at: string | null; reviewer: string } | null;
  /** Cited in this many lost bids and never in a win (D-033): worth a rework. Null otherwise. */
  losses_only: number | null;
}

export interface LibraryUsed {
  rows: LibraryUsedRow[];
  answers: number;
}

export function libraryUsed(db: Db, rfp_id: string): LibraryUsed {
  // The current version per requirement: the highest one.
  const all = db
    .select({ id: response_items.response_item_id, requirement_id: response_items.requirement_id, version: response_items.version, cites: response_items.source_content_item_ids, snapshot: response_items.retrieval_snapshot_id })
    .from(response_items)
    .where(eq(response_items.rfp_id, rfp_id))
    .all();
  const current = new Map<string, (typeof all)[number]>();
  for (const r of all) if ((current.get(r.requirement_id)?.version ?? 0) < r.version) current.set(r.requirement_id, r);
  const answers = [...current.values()].filter((r) => r.cites.length > 0);
  if (answers.length === 0) return { rows: [], answers: 0 };

  const labels = new Map(
    db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
      .from(requirements)
      .where(inArray(requirements.requirement_id, answers.map((a) => a.requirement_id)))
      .all()
      .map((r) => [r.id, r.label ?? `Requirement ${r.ordinal + 1}`] as const),
  );
  const snapIds = [...new Set(answers.map((a) => a.snapshot).filter((x): x is string => !!x))];
  const pinned = new Map<string, Set<string>>();
  for (const s of snapIds.length ? db.select({ set: retrieval_snapshots.source_set }).from(retrieval_snapshots).where(inArray(retrieval_snapshots.retrieval_snapshot_id, snapIds)).all() : []) {
    for (const src of s.set) (pinned.get(src.content_item_id) ?? pinned.set(src.content_item_id, new Set()).get(src.content_item_id)!).add(src.content_hash);
  }

  const citedBy = new Map<string, Array<{ requirement_id: string; label: string }>>();
  for (const a of answers) {
    for (const id of new Set(a.cites)) (citedBy.get(id) ?? citedBy.set(id, []).get(id)!).push({ requirement_id: a.requirement_id, label: labels.get(a.requirement_id) ?? "Answer" });
  }
  const ids = [...citedBy.keys()];
  const items = db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all();
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const open = new Map(
    db
      .select({ target: review_requests.target_id, due_at: review_requests.due_at, reviewer: review_requests.reviewer_person_id })
      .from(review_requests)
      .where(and(eq(review_requests.target_type, "content_item"), eq(review_requests.status, "open"), inArray(review_requests.target_id, ids)))
      .all()
      .map((r) => [r.target, { due_at: r.due_at, reviewer: names.get(r.reviewer) ?? r.reviewer }] as const),
  );

  const signals = outcomeSignals(db);
  const rows = items.map(
    (c): LibraryUsedRow => ({
      id: c.content_item_id,
      title: c.title,
      content_type: c.content_type,
      version: c.version,
      trust_status: c.trust_status,
      domain_tags: c.domain_tags,
      owner: c.owner_id ? (names.get(c.owner_id) ?? c.owner_id) : null,
      owner_id: c.owner_id,
      last_reviewed_at: c.last_reviewed_at,
      usage_count: c.usage_count,
      cited_by: (citedBy.get(c.content_item_id) ?? []).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
      changed_since_cited: pinned.has(c.content_item_id) && !pinned.get(c.content_item_id)!.has(c.content_hash),
      review: open.get(c.content_item_id) ?? null,
      losses_only: inLossesOnly(signals.get(c.content_item_id)) ? signals.get(c.content_item_id)!.lost : null,
    }),
  );
  // Weakest first: not approved, then changed, then by title.
  const weight = (r: LibraryUsedRow) => (APPROVED_TRUST.includes(r.trust_status as never) ? 2 : 0) + (r.changed_since_cited || r.losses_only ? -1 : 0);
  rows.sort((a, b) => weight(a) - weight(b) || a.title.localeCompare(b.title));
  return { rows, answers: answers.length };
}

/** Rows a bulk "Send for review" should pick up: not approved, changed, or only ever in losses; not already requested; still in circulation. */
export function needsReview(r: LibraryUsedRow): boolean {
  return !r.review && !OUT_OF_CIRCULATION.includes(r.trust_status as never) && (!APPROVED_TRUST.includes(r.trust_status as never) || r.changed_since_cited || !!r.losses_only);
}
