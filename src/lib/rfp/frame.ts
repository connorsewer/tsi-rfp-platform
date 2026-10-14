import { cache } from "react";
import { triageAttested } from "@/lib/ingest/stage-checks";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import {
  bid_decisions,
  extracted_fields,
  facts_registry,
  requirements,
  rfp_opportunities,
  support_tier_assignments,
} from "@/lib/domain/schema";
import type { StageFacts } from "@/lib/rfp/stages";
import { factUsage } from "@/lib/governance/registry";
import { REMOVED_STATUS } from "@/lib/extract/edit";
import { pickerRoster } from "@/lib/people/directory";

/**
 * WO-UI-04. One read for the RFP header and stage bar: the facts line, the
 * decision with its suggestion, and the progress each stage label carries.
 */
export function rfpFrame(db: Db, rfpId: string) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get();
  if (!rfp) return null;
  const roster = pickerRoster(db);
  const decision = db.select().from(bid_decisions).where(eq(bid_decisions.rfp_id, rfpId)).orderBy(desc(bid_decisions.decided_at), sql`rowid desc`).get() ?? null;
  const tier = db.select().from(support_tier_assignments).where(eq(support_tier_assignments.rfp_id, rfpId)).orderBy(desc(support_tier_assignments.assigned_at)).get() ?? null;
  const deadlineField = db
    .select()
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfpId), eq(extracted_fields.field_name, "submission_deadline")))
    .get();
  const n = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const questions = n(sql`select count(*) as n from requirements where rfp_id = ${rfpId} and kind = 'question'`);
  // Latest version per requirement, approved or final.
  const approved = n(sql`
    select count(*) as n from requirements r
    where r.rfp_id = ${rfpId} and r.kind = 'question'
      and (select status from response_items x where x.requirement_id = r.requirement_id order by version desc limit 1) in ('approved', 'final')`);
  const extracted =
    n(sql`select count(*) as n from extracted_fields where rfp_id = ${rfpId}`) + n(sql`select count(*) as n from requirements where rfp_id = ${rfpId}`) > 0;
  const drafted = n(sql`
    select count(*) as n from requirements r
    where r.rfp_id = ${rfpId} and r.kind = 'question'
      and exists (select 1 from response_items x where x.requirement_id = r.requirement_id)`);
  const facts: StageFacts = {
    // Audit A5-11: the lifecycle state says which stage the RFP is in.
    state: rfp.lifecycle_state,
    // D-151: the Triage checks are on the record (gaps or not); that, not extraction, is what the attestation means now.
    attested: triageAttested(db, rfpId),
    extracted,
    hasDecision: !!decision,
    hasTier: !!tier || !!rfp.support_tier,
    questions,
    drafted,
    approved,
    submitted: n(sql`select count(*) as n from submission_receipts where rfp_id = ${rfpId}`) > 0,
    hasOutcome: n(sql`select count(*) as n from outcome_records where rfp_id = ${rfpId}`) > 0,
    hasOwner: !!rfp.opportunity_owner_id,
  };
  const counts = {
    answers: questions,
    // write-sme.md: the sub-nav counts open questions, not every question ever asked.
    sme: n(sql`select count(*) as n from sme_questions where rfp_id = ${rfpId} and status not in ('answered', 'withdrawn', 'draft')`),
    // Audit W-16: the facts this RFP's answers use; the tab opens on those.
    registry: factUsage(db, rfpId).size || (db.select({ n: sql<number>`count(*)` }).from(facts_registry).get()?.n ?? 0),
    // AE-2: a question a person removed stays in the table as a record; the count leaves it out.
    requirements: db.select({ n: sql<number>`count(*)` }).from(requirements).where(and(eq(requirements.rfp_id, rfpId), ne(requirements.status, REMOVED_STATUS))).get()?.n ?? 0,
    fieldsMissing: n(sql`select count(*) as n from extracted_fields where rfp_id = ${rfpId} and status = 'missing'`),
  };
  // Design audit B8: a closed RFP's header reads when it closed. The outcome's confirmation is that day.
  const closedAt = rfp.lifecycle_state?.endsWith("_closed")
    ? (db.get<{ at: string | null }>(sql`select max(confirmed_at) as at from outcome_records where rfp_id = ${rfpId}`)?.at ?? null)
    : null;
  return {
    rfp,
    roster,
    closedAt,
    decision,
    tier,
    /** The deadline as a person confirmed or extraction read it, with its offset when the source had one. */
    deadlineSource: deadlineField ? (deadlineField.human_value ?? deadlineField.normalized_value ?? deadlineField.extracted_value) : null,
    facts,
    counts,
  };
}

export type RfpFrame = NonNullable<ReturnType<typeof rfpFrame>>;

/** rfpFrame once per page load: the RFP layout and its page both read it. Pages use this; acts call rfpFrame. */
export const rfpFrameForPage = cache(rfpFrame);
