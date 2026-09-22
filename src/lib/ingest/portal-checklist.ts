import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { PACKAGE_COMPLETENESS_STATE } from "@/lib/domain/enums";

type PackageCompletenessState = (typeof PACKAGE_COMPLETENESS_STATE)[number];

const NINE_CHECKS = [
  "downloadable_files_checked",
  "questionnaire_sections_checked",
  "upload_sections_checked",
  "q_and_a_checked",
  "addenda_checked",
  "submission_instructions_checked",
  "non_downloadable_content_captured",
  "hidden_tabs_or_sections_checked",
  "character_limits_checked",
] as const;

export interface PortalChecklistInput {
  portal_name?: string | null;
  portal_url?: string | null;
  downloadable_files_checked: boolean;
  questionnaire_sections_checked: boolean;
  upload_sections_checked: boolean;
  q_and_a_checked: boolean;
  addenda_checked: boolean;
  submission_instructions_checked: boolean;
  non_downloadable_content_captured: boolean;
  hidden_tabs_or_sections_checked: boolean;
  character_limits_checked: boolean;
  package_complete: boolean;
  known_gaps?: string[];
  access_blockers?: string[];
}

/** State machine guard `package_state_in_complete_incomplete_known_or_blocked`. */
const CAN_START_EXTRACTION_STATES: PackageCompletenessState[] = ["complete_attested", "incomplete_known", "blocked_access"];

/**
 * WO-ingest step 7 rule, in order: any access_blockers -> blocked_access;
 * package_complete && all nine checks && attested_by -> complete_attested;
 * known_gaps non-empty -> incomplete_known; else incomplete_unknown.
 * `complete_attested` is structurally impossible without a non-empty `attested_by` (BR-008).
 */
function completenessState(input: PortalChecklistInput, attested_by: string): PackageCompletenessState {
  if ((input.access_blockers ?? []).length > 0) return "blocked_access";
  const allNineChecked = NINE_CHECKS.every((k) => input[k]);
  if (input.package_complete && allNineChecked && attested_by.trim().length > 0) return "complete_attested";
  if ((input.known_gaps ?? []).length > 0) return "incomplete_known";
  return "incomplete_unknown";
}

export async function attestPackage(
  db: Db,
  rfp_id: string,
  checklist: PortalChecklistInput,
  attested_by: string,
  opts: { correlation_id: string },
): Promise<{ portal_checklist_id: string; state: PackageCompletenessState; lifecycle_advanced: boolean }> {
  attested_by = attested_by.trim();
  if (!attested_by) throw new Error("Name the person attesting this package."); // BR-008
  const state = completenessState(checklist, attested_by);
  const now = new Date().toISOString();

  const row = db
    .insert(portal_checklists)
    .values({
      rfp_id,
      portal_name: checklist.portal_name ?? null,
      portal_url: checklist.portal_url ?? null,
      downloadable_files_checked: checklist.downloadable_files_checked,
      questionnaire_sections_checked: checklist.questionnaire_sections_checked,
      upload_sections_checked: checklist.upload_sections_checked,
      q_and_a_checked: checklist.q_and_a_checked,
      addenda_checked: checklist.addenda_checked,
      submission_instructions_checked: checklist.submission_instructions_checked,
      non_downloadable_content_captured: checklist.non_downloadable_content_captured,
      hidden_tabs_or_sections_checked: checklist.hidden_tabs_or_sections_checked,
      character_limits_checked: checklist.character_limits_checked,
      package_complete: checklist.package_complete,
      known_gaps: checklist.known_gaps ?? [],
      access_blockers: checklist.access_blockers ?? [],
      attested_by,
      attested_at: now,
      last_checked_at: now,
    })
    .returning()
    .get();

  const previous = db
    .select({ package_completeness_state: rfp_opportunities.package_completeness_state, lifecycle_state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();

  // The attestation is what makes a package "ready": the only writer of
  // package_acquisition -> package_ready (state_machine guard, extract reads it).
  const advance = previous?.lifecycle_state === "package_acquisition" && CAN_START_EXTRACTION_STATES.includes(state);

  db.update(rfp_opportunities)
    .set({
      package_completeness_state: state,
      updated_at: now,
      ...(advance ? { lifecycle_state: "package_ready" as const, next_action: "Run extraction" } : {}),
    })
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .run();

  db.insert(workflow_events)
    .values({
      correlation_id: opts.correlation_id,
      rfp_id,
      event_type: "portal_checklist.attested",
      actor_type: "user",
      actor_id: attested_by,
      related_object_type: "portal_checklist",
      related_object_id: row.portal_checklist_id,
      metadata: { state },
    })
    .run();

  db.insert(workflow_events)
    .values({
      correlation_id: opts.correlation_id,
      rfp_id,
      event_type: "package.completeness_changed",
      actor_type: "system",
      actor_id: "ingest.attestPackage",
      previous_state: previous?.package_completeness_state ?? null,
      new_state: state,
      metadata: {},
    })
    .run();

  if (advance) {
    db.insert(workflow_events)
      .values({
        correlation_id: opts.correlation_id,
        rfp_id,
        event_type: "rfp.state_changed",
        actor_type: "system",
        actor_id: "ingest.attestPackage",
        previous_state: "package_acquisition",
        new_state: "package_ready",
        reason: `Package attested as ${state.replace(/_/g, " ")} by ${attested_by}`,
        metadata: { portal_checklist_id: row.portal_checklist_id },
      })
      .run();
  }

  return { portal_checklist_id: row.portal_checklist_id, state, lifecycle_advanced: advance };
}

export function canStartExtraction(db: Db, rfp_id: string): boolean {
  const rfp = db
    .select({ package_completeness_state: rfp_opportunities.package_completeness_state })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();
  if (!rfp) return false;
  return CAN_START_EXTRACTION_STATES.includes(rfp.package_completeness_state);
}
