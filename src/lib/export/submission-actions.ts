import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { allowanceUsedUp } from "@/lib/ask/spend";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { CONFIRMATION_TYPE, FINAL_OUTCOME, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { rfp_opportunities } from "@/lib/domain/schema";
import { readLossOnRecord } from "@/lib/outcomes/loss-judge";
import { label } from "@/lib/rfp/labels";
import { count } from "@/lib/format/count";
import { confirmInstruction } from "./compliance-matrix";
import { placementState, startPlacements } from "./compliance-suggest";
import { finalQaStatus, signOffFinalQa, startFinalQa } from "./final-qa";
import { responseRead, startResponseRead } from "./response-read";
import { authorizeSubmission, confirmNoArtifacts, recordOutcome, recordReceipt, resolveOutcomeMismatch, type Result } from "./submission";

/**
 * Submission, on the line (D-181: "authorizing or recording a submission"). Line acts are defined
 * like any other, so the button runs through the same gate and closed check, but Ask gets no tool
 * for them: it prepares everything up to the act and takes the person to the page.
 *
 * Slice C (WO-ask step 2) adds the rest of Submit. Final QA's sign-off, an instruction's place, "no
 * forms required" and the outcome are a person's word (rule 12), so they are confirm acts with no
 * tool. Starting final QA, reading the response again and suggesting places set off background
 * runs, so they go on a card the person presses. Final QA's own two reads stay the app's; reading
 * again or suggesting places on a press is charged to the presser (D-182).
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// "Mine" counts and the Today queue read the submission, so Today refreshes with the RFP.
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;
const nope = (message: string) => refuse("invalid_input", message);
const said = <T>(r: Result<T>, message: (value: T) => string): Said => (r.ok ? { ok: true, message: message(r.value) } : { ok: false, message: r.error });

/** The RFP's state and last change, so a card read before the RFP moved reads moved_on. */
function rfpVersion(db: Db, id: string): Record<string, string> {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state, at: rfp_opportunities.updated_at }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get();
  return { [`rfp:${id}`]: digest(rfp?.s ?? null, rfp?.at ?? null) };
}

/** Final QA's start (D-119, D-121): the state move and the two background reads it sets off. */
function startPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const qa = finalQaStatus(db, id);
  if (qa.state === "in_qa") return nope("Final QA has already started.");
  if (qa.state === "signed_off") return nope("Final QA is already signed off.");
  if (qa.state === "not_ready") return nope(`${qa.reason} Final QA starts when every question is approved.`);
  return {
    says: `Start final QA on ${count(qa.questions, "approved question")}: the RFP moves to Final QA, the whole response is read for conflicts, and each open instruction gets a suggested place`,
    shows: { moves_to: label("final_qa"), questions: qa.questions, reads: ["The whole response, for conflicts", "Where each open instruction is met"] },
    versions: rfpVersion(db, id),
  };
}

function readPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const r = responseRead(db, id);
  if (r.reading) return refusal("step_running", { step: "The read of the whole response" });
  if (r.answers === 0) return nope("No answer is approved yet, so there is nothing to read.");
  return {
    says: `Read the whole response again: ${count(r.answers, "approved answer")}, for conflicts`,
    shows: { answers: r.answers, last_read_at: r.read?.at ?? null, last_read_stale: r.read?.stale ?? null },
    versions: { [`final_qa_read:${id}`]: digest(r.read?.at ?? null) },
  };
}

function placementsPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const p = placementState(db, id);
  if (p.running) return refusal("step_running", { step: "The search for where instructions are met" });
  if (!p.open) return nope("Every instruction on the compliance matrix is confirmed, so there is nothing to place.");
  return {
    says: `Suggest where the response meets ${count(p.open, "open instruction")}`,
    shows: { open: p.open, last_at: p.last_at },
    versions: { [`placements:${id}`]: digest(p.last_at) },
  };
}

const outcome = z.enum(FINAL_OUTCOME, { error: "Pick the final outcome." });

export const SUBMISSION_ACTIONS = {
  /** submit.md "Authorize the submission". Records who said go, for this exact package. Nothing is sent. */
  submission_authorize: defineAction({
    name: "submission_authorize",
    title: "Authorize the submission",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how this is being submitted." }),
      rationale: z.string().trim().min(1, { error: "Say why this package is ready to go." }),
      conditions: z.array(z.string()),
      package_version: z.string(),
    }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = authorizeSubmission(db, { ...i, package_version: i.package_version || "v1", authorized_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return { ok: true, message: `Submission authorized for package ${r.value.package_version}, checksum ${r.value.package_checksum.slice(0, 12)}. Nothing was sent.` };
    },
  }),

  /** Evidence of a submission a person made elsewhere. Nothing is sent from here. */
  submission_record_receipt: defineAction({
    name: "submission_record_receipt",
    title: "Record the receipt",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how it was submitted." }),
      confirmation_type: z.enum(CONFIRMATION_TYPE, { error: "Pick what kind of confirmation you have." }),
      confirmation_identifier: z.string(),
      evidence_references: z.array(z.string()),
    }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = recordReceipt(db, { ...i, submitted_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return {
        ok: true,
        message: r.value.confirmation_identifier ? `Receipt recorded: ${r.value.confirmation_identifier}.` : "Receipt recorded. Delivery reads unknown until there's a confirmation number.",
      };
    },
  }),

  /** Final QA's start, allowed once every question is approved. It moves the RFP and sets off two reads, so it goes on a card (H3). */
  final_qa_start: defineAction({
    name: "final_qa_start",
    title: "Start final QA",
    describe: "Moves the RFP to Final QA once every question is approved, and starts the read of the whole response and the suggested places for open instructions.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, note: z.string().describe("A note for the record, or an empty string.") }),
    preview: (i, { db }) => startPreview(db, i.rfp_id),
    lasting: "The RFP moves to Final QA, and the two background reads it starts run on the app's own allowance, not yours.",
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = startFinalQa(db, { rfp_id: i.rfp_id, started_by: principal.actor_id, note: i.note });
      if (!r.ok) return { ok: false, message: r.error };
      const gw = await gatewayOf(gateway);
      // D-119: the whole response is read once as QA starts; D-121: the open instructions get suggested places.
      startResponseRead(db, gw, i.rfp_id, principal.actor_id);
      startPlacements(db, gw, i.rfp_id, principal.actor_id);
      return { ok: true, message: "Final QA started. The whole response is being read for conflicts." };
    },
  }),

  /** D-119: read the whole response again, after edits or when the last read didn't finish. */
  response_read_again: defineAction({
    name: "response_read_again",
    title: "Read the whole response again",
    describe: "Reads every approved answer together again for conflicts, in a background run; the findings show on Final QA.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => readPreview(db, i.rfp_id),
    lasting: "The read runs a model, charged to you, and its findings replace the last read's on Final QA.",
    rfp: onRfp,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance");
      startResponseRead(db, await gatewayOf(gateway), i.rfp_id, principal.actor_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: "Reading the whole response." };
    },
  }),

  /** D-121: suggest where each open instruction on the compliance matrix is met. */
  placements_suggest: defineAction({
    name: "placements_suggest",
    title: "Suggest where instructions are met",
    describe: "Suggests where the response meets each open instruction on the compliance matrix, in a background run; a person confirms each place.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => placementsPreview(db, i.rfp_id),
    lasting: "The search runs a model, charged to you, and its suggestions replace the last ones on the Checklist.",
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/submission`],
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance");
      return startPlacements(db, await gatewayOf(gateway), i.rfp_id, principal.actor_id, chargedToStarter(principal.actor_id));
    },
  }),

  /** Final QA's sign-off with a note. The RFP stays at final_qa until the submission is authorized. */
  final_qa_sign_off: defineAction({
    name: "final_qa_sign_off",
    title: "Sign off final QA",
    describe: "Records a person's sign-off of final QA with a note saying what they checked.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, note: z.string().trim().min(1, { error: "Say what final QA checked." }) }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = signOffFinalQa(db, { rfp_id: i.rfp_id, signed_off_by: principal.actor_id, note: i.note });
      return r.ok ? { ok: true, message: "Final QA signed off. Authorizing the submission is next." } : { ok: false, message: r.error };
    },
  }),

  /** D-030: a person says where the response meets a mandatory instruction. */
  instruction_confirm: defineAction({
    name: "instruction_confirm",
    title: "Confirm where an instruction is met",
    describe: "Records a person's word on where the response meets a mandatory instruction on the compliance matrix.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id: z.string().min(1), how: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => confirmInstruction(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, how: i.how, actor_id: principal.actor_id }),
  }),

  /** S-01. A person says the solicitation asks for no separate artifacts, and what they checked. */
  submission_no_artifacts: defineAction({
    name: "submission_no_artifacts",
    title: "Say no forms or exhibits are required",
    describe: "Records a person's word that the solicitation asks for no separate forms or exhibits, with what they checked.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, note: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => said(confirmNoArtifacts(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, note: i.note }), () => "Recorded: no forms or exhibits are required."),
  }),

  /** BR-010, rule 12. The final outcome against the CRM's disposition; a match closes the RFP. Works on a closed RFP too. */
  outcome_record: defineAction({
    name: "outcome_record",
    title: "Record an RFP's outcome",
    describe: "Records a person's final outcome for the RFP beside the CRM's disposition, closing it when the two agree.",
    class: "confirm",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, deal_status: z.string().nullable(), final_outcome: outcome, outcome_reason: z.string(), client_feedback: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = recordOutcome(db, { rfp_id: i.rfp_id, deal_status: i.deal_status || null, final_outcome: i.final_outcome, outcome_reason: i.outcome_reason, confirmed_by: principal.actor_id, client_feedback: i.client_feedback });
      if (!r.ok) return { ok: false, message: r.error };
      void readLossOnRecord(db, await gatewayOf(gateway), i.rfp_id);
      const row = r.value;
      return {
        ok: true,
        message:
          row.reconciliation_status === "mismatch"
            ? "Recorded as a mismatch: the CRM and this record disagree. Resolve it below."
            : row.reconciliation_status === "pending_confirmation"
              ? `Outcome recorded: ${label(row.final_outcome ?? "unknown")}. The RFP closes once the CRM's disposition is recorded and matches.`
              : `Outcome recorded: ${label(row.final_outcome ?? "unknown")}.`,
      };
    },
  }),

  /** Rule 12 "outcome mismatch resolution": a person picks the final outcome over two disagreeing sources. */
  outcome_resolve_mismatch: defineAction({
    name: "outcome_resolve_mismatch",
    title: "Resolve an outcome mismatch",
    describe: "Records a person's final outcome over a CRM disposition that disagrees, with why; both sources stay on the record.",
    class: "confirm",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, final_outcome: outcome, rationale: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = resolveOutcomeMismatch(db, { rfp_id: i.rfp_id, final_outcome: i.final_outcome, reason: i.rationale, resolved_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      void readLossOnRecord(db, await gatewayOf(gateway), i.rfp_id);
      return { ok: true, message: `Mismatch resolved: ${label(r.value.final_outcome ?? "unknown")}. Both sources stay on the record.` };
    },
  }),
};
