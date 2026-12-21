import { and, desc, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { APPROVED_CURRENT } from "@/lib/domain/latest-version";
import { response_items, workflow_events } from "@/lib/domain/schema";
import { liveReceipts } from "@/lib/export/receipts";

/**
 * D-566: only what TSI sent feeds the library. An answer approved while a bid is drafted is not final,
 * since the last edits often happen in Word, so an RFP's answers reach From RFPs and the carry (D-226) only once its
 * submission receipt names them. The other feed, a proposal sent outside Signet, comes in through "Add a submitted
 * proposal" (`shipped_answers`). This is the one place that says which RFP answers were sent.
 *
 * `since` is the carry's own cut-off (`CARRY_STARTS`): it never writes an old receipt into the library by itself. From
 * RFPs takes every receipt.
 */
export function sentAnswerIds(db: Db | Tx, opts: { rfp_id?: string; since?: string } = {}): Set<string> {
  return new Set(liveReceipts(db, opts).flatMap((r) => r.shipped_response_item_ids));
}

/** Where a bid's sent versions were read from, best first. */
export type SentFrom = "receipt" | "export" | "approved";
export interface SentVersions {
  ids: Set<string>;
  from: SentFrom;
}

const EXPORTS = ["export.docx_created", "export.xlsx_filled"] as const;
/** Ids per read, well under SQLite's bound-value limit as the history grows. */
const CHUNK = 500;

/**
 * D-630. The answer versions each bid sent, keyed on the version that went out, never the newest approved one: an
 * answer edited after the bid (a v2 made later, for the Library) leaves v1 as what that bid sent. Read, best first,
 * from the newest live receipt; else the last export of each file up to the send authorization; else each question's
 * current approved version. Every RFP asked for gets an entry. A reader only: it never refuses (D-545).
 */
export function sentVersions(db: Db | Tx, rfp_ids: readonly string[]): Map<string, SentVersions> {
  const out = new Map<string, SentVersions>();
  if (!rfp_ids.length) return out;

  // Only the newest receipt counts; one that names no versions (kept before D-566) sends the read on to the exports.
  const seen = new Set<string>();
  for (const r of liveReceipts(db, { rfp_ids })) {
    if (seen.has(r.rfp_id)) continue;
    seen.add(r.rfp_id);
    if (r.shipped_response_item_ids.length) out.set(r.rfp_id, { ids: new Set(r.shipped_response_item_ids), from: "receipt" });
  }

  const left = () => rfp_ids.filter((id) => !out.has(id));
  if (left().length) {
    const events = db
      .select({ rfp_id: workflow_events.rfp_id, type: workflow_events.event_type, sequence: workflow_events.sequence, object: workflow_events.related_object_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(inArray(workflow_events.rfp_id, left()), inArray(workflow_events.event_type, ["submission.authorized", ...EXPORTS])))
      .orderBy(desc(workflow_events.sequence))
      .all();
    const authorized = new Map<string, number>();
    for (const e of events) if (e.type === "submission.authorized" && e.rfp_id && !authorized.has(e.rfp_id)) authorized.set(e.rfp_id, e.sequence);
    const files = new Set<string>();
    for (const e of events) {
      if (e.type === "submission.authorized" || !e.rfp_id) continue;
      const until = authorized.get(e.rfp_id);
      if (until !== undefined && e.sequence > until) continue;
      // The newest export of each file is the one that went out.
      const file = `${e.rfp_id}:${e.type === "export.docx_created" ? "docx" : `xlsx:${e.object}`}`;
      if (files.has(file)) continue;
      files.add(file);
      const ids = (e.metadata as { response_item_ids?: unknown }).response_item_ids;
      if (!Array.isArray(ids)) continue;
      const sent = out.get(e.rfp_id) ?? { ids: new Set<string>(), from: "export" as const };
      for (const id of ids) if (typeof id === "string") sent.ids.add(id);
      out.set(e.rfp_id, sent);
    }
  }

  const rest = left();
  if (rest.length) {
    for (const id of rest) out.set(id, { ids: new Set(), from: "approved" });
    for (const r of db.select({ rfp_id: response_items.rfp_id, id: response_items.response_item_id }).from(response_items).where(and(inArray(response_items.rfp_id, rest), APPROVED_CURRENT)).all()) out.get(r.rfp_id)!.ids.add(r.id);
  }
  return out;
}

/** The cited library entries of the versions each bid sent: one read for many bids. */
export function sentSources(db: Db | Tx, rfp_ids: readonly string[]): Map<string, Set<string>> {
  const sent = sentVersions(db, rfp_ids);
  const owner = new Map<string, string>();
  for (const [rfp_id, s] of sent) for (const id of s.ids) owner.set(id, rfp_id);
  const out = new Map<string, Set<string>>(rfp_ids.map((id) => [id, new Set<string>()]));
  const ids = [...owner.keys()];
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const r of db.select({ id: response_items.response_item_id, sources: response_items.source_content_item_ids }).from(response_items).where(inArray(response_items.response_item_id, ids.slice(i, i + CHUNK))).all()) {
      for (const s of r.sources ?? []) out.get(owner.get(r.id)!)!.add(s);
    }
  }
  return out;
}
