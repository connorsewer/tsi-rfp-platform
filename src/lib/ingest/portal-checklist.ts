import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { SUBMISSION_METHOD, type PACKAGE_COMPLETENESS_STATE } from "@/lib/domain/enums";
import type { SubmissionMethod } from "@/lib/extract/submission-method";
import { isClosed } from "@/lib/rfp/lifecycle";
import { BOOL_CHECKS, latestChecklist, portalExpected, type BoolCheck, type StageCheckKey } from "./stage-checks";

type PackageCompletenessState = (typeof PACKAGE_COMPLETENESS_STATE)[number];

export interface PortalChecklistInput {
  portal_name?: string | null;
  portal_url?: string | null;
  /**
   * D-151. The Triage attestation asks only for the portal and the downloadable files; a check left
   * out here keeps the value it had on the last row (the later stages confirm theirs where their work happens).
   */
  downloadable_files_checked?: boolean;
  questionnaire_sections_checked?: boolean;
  upload_sections_checked?: boolean;
  q_and_a_checked?: boolean;
  addenda_checked?: boolean;
  submission_instructions_checked?: boolean;
  non_downloadable_content_captured?: boolean;
  hidden_tabs_or_sections_checked?: boolean;
  character_limits_checked?: boolean;
  package_complete?: boolean;
  known_gaps?: string[];
  access_blockers?: string[];
  /** What a person found, per check ("Two files behind a login"). Kept on the event. */
  notes?: Partial<Record<StageCheckKey, string>>;
  /** The person's correction of how the RFP is submitted, when the files had it wrong. */
  submission_method?: SubmissionMethod[] | null;
}

/**
 * D-151, in order: any access_blockers -> blocked_access; the Triage checks confirmed (the portal
 * named, unless there is none, and the downloadable files reviewed) with no known gaps and a named
 * person -> complete_attested; known_gaps -> incomplete_known; else incomplete_unknown.
 * `complete_attested` is structurally impossible without a non-empty `attested_by` (BR-008).
 */
function completenessState(
  row: { downloadable_files_checked: boolean; portal_name: string | null; portal_url: string | null; known_gaps: string[]; access_blockers: string[] },
  portal: boolean,
  attested_by: string,
): PackageCompletenessState {
  if (row.access_blockers.length > 0) return "blocked_access";
  const triage = row.downloadable_files_checked && (!portal || !!(row.portal_name?.trim() || row.portal_url?.trim()));
  if (triage && row.known_gaps.length === 0 && attested_by.trim().length > 0) return "complete_attested";
  if (row.known_gaps.length > 0) return "incomplete_known";
  return "incomplete_unknown";
}

/**
 * The Triage attestation: a record of what the portal held when the package was pulled. It no
 * longer unlocks extraction (the files are read as soon as they arrive); it gates a pursue decision.
 */
export async function attestPackage(
  db: Db,
  rfp_id: string,
  checklist: PortalChecklistInput,
  attested_by: string,
  opts: { correlation_id: string },
): Promise<{ portal_checklist_id: string; state: PackageCompletenessState }> {
  attested_by = attested_by.trim();
  if (!attested_by) throw new Error("Name the person attesting this package."); // BR-008
  const rfpRow = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfpRow) throw new Error("No such RFP.");
  if (isClosed(rfpRow.lifecycle_state)) throw new Error("This RFP is closed. Reopen it from its details to attest again.");
  const now = new Date().toISOString();

  // A corrected submission method is the RFP's, recorded like any details edit.
  const corrected = checklist.submission_method?.filter((m) => (SUBMISSION_METHOD as readonly string[]).includes(m));
  let methods = rfpRow.submission_method;
  if (corrected && corrected.length > 0 && [...corrected].sort().join() !== [...methods].sort().join()) {
    db.update(rfp_opportunities).set({ submission_method: corrected, updated_at: now }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    db.insert(workflow_events)
      .values({
        correlation_id: opts.correlation_id,
        rfp_id,
        event_type: "rfp.details_edited",
        actor_type: "user",
        actor_id: attested_by,
        reason: "Submission method corrected at the Triage checks.",
        related_object_type: "rfp_opportunity",
        related_object_id: rfp_id,
        metadata: { before: { submission_method: methods }, after: { submission_method: corrected } },
      })
      .run();
    methods = corrected;
  }
  const portal = portalExpected(methods);

  const previous = latestChecklist(db, rfp_id);
  const checks = Object.fromEntries(BOOL_CHECKS.map((k) => [k, checklist[k] ?? previous?.[k] ?? false])) as Record<BoolCheck, boolean>;
  const values = {
    rfp_id,
    portal_name: checklist.portal_name?.trim() || null,
    portal_url: checklist.portal_url?.trim() || null,
    ...checks,
    known_gaps: checklist.known_gaps ?? [],
    access_blockers: checklist.access_blockers ?? [],
  };
  const state = completenessState(values, portal, attested_by);
  const row = db
    .insert(portal_checklists)
    .values({ ...values, attested_by, attested_at: now, last_checked_at: now })
    .returning()
    .get();

  const confirmed: StageCheckKey[] = [...(values.portal_name || values.portal_url ? (["portal_named"] as const) : []), ...BOOL_CHECKS.filter((k) => checklist[k] === true)];
  const notes = Object.fromEntries(
    Object.entries(checklist.notes ?? {}).flatMap(([k, v]) => (v?.trim() && confirmed.includes(k as StageCheckKey) ? [[k, v.trim().slice(0, 300)]] : [])),
  );
  db.insert(workflow_events)
    .values({
      correlation_id: opts.correlation_id,
      rfp_id,
      event_type: "portal_checklist.attested",
      actor_type: "user",
      actor_id: attested_by,
      related_object_type: "portal_checklist",
      related_object_id: row.portal_checklist_id,
      metadata: { state, stage: "triage", confirmed, notes, not_applicable: portal ? [] : ["portal_named"] },
    })
    .run();

  db.update(rfp_opportunities).set({ package_completeness_state: state, updated_at: now }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  db.insert(workflow_events)
    .values({
      correlation_id: opts.correlation_id,
      rfp_id,
      event_type: "package.completeness_changed",
      actor_type: "system",
      actor_id: "ingest.attestPackage",
      previous_state: rfpRow.package_completeness_state,
      new_state: state,
      metadata: {},
    })
    .run();

  return { portal_checklist_id: row.portal_checklist_id, state };
}

/**
 * D-151. Extraction no longer waits for an attestation: the package is read as soon as its files
 * are in. What stays is that a closed RFP's package isn't read again.
 */
export function canStartExtraction(db: Db, rfp_id: string): boolean {
  const rfp = db.select({ lifecycle_state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return !!rfp && !isClosed(rfp.lifecycle_state);
}
