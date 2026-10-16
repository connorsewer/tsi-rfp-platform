import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, package_items, response_items, rfp_exhibits, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { EXPERT_REPLY_PREFIX, isExpertReplyId, smeIdOf } from "@/lib/retrieve/expert-replies";
import { hiddenPractice } from "@/lib/tour/practice-scope";
import { loadEvidence, type Evidence, type EvidenceRef } from "./load";

/**
 * D-132. The evidence panel opens any `?ev=` it is handed, and a reference names a row, not a
 * reader. A practice RFP shows only to the person working it, so its package text, answers,
 * expert replies, runs and events open only for them. To anyone else the reference reads exactly
 * as one that names nothing, so the panel says no more than a wrong id would.
 */
export function loadEvidenceFor(db: Db, ref: EvidenceRef, actorId: string): Evidence {
  const hidden = hiddenPractice(db, actorId);
  if (hidden.size === 0) return loadEvidence(db, ref);
  const rfp = evidenceRfp(db, ref);
  if (!rfp || !hidden.has(rfp)) return loadEvidence(db, ref);
  // A library item is shared; only the answer it is framed by belongs to the practice RFP.
  if (ref.kind === "item" && !isExpertReplyId(ref.id)) return loadEvidence(db, { kind: "item", id: ref.id });
  return loadEvidence(db, { kind: ref.kind, id: isExpertReplyId(ref.id) ? EXPERT_REPLY_PREFIX + NOTHING : NOTHING });
}

/** An id no row carries: the load then answers with its own "no such row" words. */
const NOTHING = "\u0000";

/** The RFP a reference reads from, or null when it reads none (facts, bare library items). */
export function evidenceRfp(db: Db, ref: EvidenceRef): string | null {
  switch (ref.kind) {
    case "item":
      if (isExpertReplyId(ref.id)) return smeRfp(db, smeIdOf(ref.id));
      return ref.context ? (db.select({ rfp: response_items.rfp_id }).from(response_items).where(eq(response_items.response_item_id, ref.context)).get()?.rfp ?? null) : null;
    case "chunk":
    case "page":
      return packageRfp(db, ref.id);
    case "ref": {
      const sr = db.select().from(source_references).where(eq(source_references.source_reference_id, ref.id)).get();
      return sr?.source_object_type === "package_item" ? packageRfp(db, sr.source_object_id) : null;
    }
    case "run":
      return db.select({ rfp: ai_runs.rfp_id }).from(ai_runs).where(eq(ai_runs.ai_run_id, ref.id)).get()?.rfp ?? null;
    case "event": {
      const by = /^\d+$/.test(ref.id) ? eq(workflow_events.sequence, Number(ref.id)) : eq(workflow_events.event_id, ref.id);
      return db.select({ rfp: workflow_events.rfp_id }).from(workflow_events).where(by).get()?.rfp ?? null;
    }
    case "fact":
      return null;
    case "exhibit":
      return db.select({ rfp: rfp_exhibits.rfp_id }).from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, ref.id)).get()?.rfp ?? null;
  }
}

const packageRfp = (db: Db, id: string) => db.select({ rfp: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, id)).get()?.rfp ?? null;
const smeRfp = (db: Db, id: string) => db.select({ rfp: sme_questions.rfp_id }).from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()?.rfp ?? null;
