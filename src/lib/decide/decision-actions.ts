import { z } from "zod";
import { defineAction, type ActionPreview, type PersonField } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { latestStepJob, startFirstDraftsAfter, startStep, STEP_NAME } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { DECISION_SOURCE, PURSUIT_DECISION } from "@/lib/domain/enums";
import { isJobLive } from "@/lib/extract/jobs";
import { label } from "@/lib/rfp/labels";
import { rfpIs } from "@/lib/rfp/state-words";
import { latestPackage } from "./context";
import { recordBidDecision } from "./decision";
import { decisionPreview, preDecisionPreview, type DecisionAct } from "./decision-previews";
import { LANES } from "./form-words";
import { authorizePreDecisionWork } from "./predecision";
import { addTeamNote, TEAM_NOTE_MAX } from "./team-notes";

/** The pursue decision, its revision and pre-decision work are rule 12's, so they are confirm acts. Model runs go on a card, charged to the person. */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** A guard's message reaches the form instead of a stack trace. */
function attempt(run: () => string): Said {
  try {
    return { ok: true, message: run() };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

function stepPreview(db: Db, id: string, kind: "decision_package" | "tier_recommendation"): ActionPreview | ActionRefusal {
  const job = latestStepJob(db, id, kind);
  if (isJobLive(job)) return refusal("step_running", { step: STEP_NAME[kind] });
  const last = latestPackage(db, id);
  return {
    says:
      kind === "decision_package"
        ? `${last ? "Write the decision package again" : "Write the decision package"} from the RFP's requirements, gates and library read`
        : "Suggest a support tier from the decision package",
    shows: { last_package_at: last?.generated_at ?? null },
    versions: { [`decision:${id}`]: digest(last?.decision_package_id ?? null, job?.job_id ?? null) },
  };
}

function runStep(kind: "decision_package" | "tier_recommendation") {
  return async (i: { rfp_id: string }, { db, principal, gateway }: { db: Db; principal: { actor_id: string }; gateway?: AiGateway }): Promise<Said> => {
    if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
    const r = startStep(db, await gatewayOf(gateway), i.rfp_id, kind, { actor_id: principal.actor_id });
    return { ok: r.ok, message: r.message };
  };
}

const decisionInput = z.object({
  rfp_id,
  decision: z.enum(PURSUIT_DECISION, { error: "Choose a decision." }),
  decision_source: z.enum(DECISION_SOURCE, { error: "Choose the lane: standard, owner pre-decided or executive override." }),
  // D-545 (NB-4): optional; the record fills a default.
  rationale: z.string().trim().default(""),
  next_action: z.string().trim().default(""),
  conditions: z.array(z.string()),
  decision_package_id: z.string().nullable().describe("The RFP's latest decision package: package.id on its Decision page, or null when it has none (a decision is recorded without one)."),
  override_reason: z.string(),
  evidence_reference_ids: z.array(z.string()),
  /** The executive who overrode; otherwise the person acting. */
  decision_owner_id: z.string().default(""),
});

/** Rule 12: only the person fills these, in the Decision form's order (`form: "pursue"`). */
const decisionPerson: PersonField<keyof z.output<typeof decisionInput> & string>[] = [
  { name: "decision", label: "Decision", kind: "choice", required: true, options: PURSUIT_DECISION.map((d) => ({ value: d, label: label(d) })) },
  // `committee_decision` stays in the enum for older rows.
  { name: "decision_source", label: "Who decided", kind: "choice", required: true, options: LANES.map((l) => ({ value: l.value, label: l.label, hint: l.help })) },
  { name: "decision_owner_id", label: "Executive who decided", kind: "choice", required: true, when: { field: "decision_source", is: ["executive_override"] } },
  { name: "rationale", label: "Rationale" },
  { name: "override_reason", label: "Why, and why it differs from the suggestion", kind: "words", when: { field: "decision", differs: true } },
  { name: "next_action", label: "Next action", kind: "line" },
  { name: "conditions", label: "Conditions accepted", kind: "lines" },
  { name: "evidence_reference_ids", label: "Evidence considered", kind: "picks" },
];

function decide(act: DecisionAct) {
  return async (i: z.output<typeof decisionInput>, { db, principal, gateway }: { db: Db; principal: { actor_id: string; correlation_id: string }; gateway?: AiGateway }): Promise<Said> => {
    let result: ReturnType<typeof recordBidDecision>;
    try {
      result = recordBidDecision(db, {
        rfp_id: i.rfp_id,
        decision: i.decision,
        decision_source: i.decision_source,
        decision_owner_id: i.decision_source === "executive_override" && i.decision_owner_id.trim() ? i.decision_owner_id.trim() : principal.actor_id,
        rationale: i.rationale,
        conditions: i.conditions,
        decision_package_id: i.decision_package_id || null,
        override_reason: i.override_reason,
        evidence_reference_ids: i.evidence_reference_ids.filter(Boolean),
        next_action: i.next_action,
        correlation_id: principal.correlation_id,
        revises: act === "revise",
      });
    } catch (err) {
      return { ok: false, message: plainError(err) };
    }
    const moved = result.new_state === result.previous_state ? "The RFP stays where it is." : `The RFP is now ${rfpIs(result.new_state)}.`;
    const pursued = result.new_state === "pursue_approved";
    const gw = pursued ? await gatewayOf(gateway) : null;
    const next = gw && startStep(db, gw, i.rfp_id, "plan", { after: "pursued" }).ok ? " A tier suggestion and a plan for it are on their way to Plan & assign." : "";
    // D-506 step 2
    if (gw) await startFirstDraftsAfter(db, gw, i.rfp_id, "pursue");
    return { ok: true, message: `Decision ${act === "revise" ? "revised" : "recorded"}${result.override_flag ? " as an override" : ""}. ${moved}${next}` };
  };
}

const note = z
  .string()
  .trim()
  .min(1, { error: "Write the note first." })
  .max(TEAM_NOTE_MAX, { error: `Keep the note under ${TEAM_NOTE_MAX.toLocaleString("en-US")} characters.` });

export const DECISION_ACTIONS = {
  /** D-194. Undo appends its withdrawal. */
  decision_note_add: defineAction({
    name: "decision_note_add",
    title: "Add a note for the decision package",
    describe: "Adds a person's note to the RFP's Decision page, in their words, for the decision package to weigh the next time it is written.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, note: note.describe("The note, in the person's own words: what they know about this bid that the RFP does not say.") }),
    editable: ["note"],
    preview: (i, { db }) => ({
      says: `Add a note for the decision package: “${i.note}”`,
      shows: { note: i.note },
      versions: { [`decision:${i.rfp_id}`]: digest(latestPackage(db, i.rfp_id)?.decision_package_id ?? null) },
    }),
    refresh: (i) => [`/rfps/${i.rfp_id}/decision`],
    run: (i, { db, principal }): Said =>
      attempt(() => {
        addTeamNote(db, principal, { rfp_id: i.rfp_id, text: i.note });
        return latestPackage(db, i.rfp_id) ? "Note added. Generate a new version of the package for it to weigh the note." : "Note added. The decision package will weigh it when it is written.";
      }),
  }),

  /** D-067: a background job; the stage bar carries its progress. */
  decision_package_run: defineAction({
    name: "decision_package_run",
    title: "Write the decision package",
    describe: "Writes the RFP's decision package, the read the bid decision is made from, in a background run.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => stepPreview(db, i.rfp_id, "decision_package"),
    lasting: "Writing the package runs a model, charged to you, and the bid decision reads the new package from then on.",
    run: runStep("decision_package"),
  }),

  tier_recommend: defineAction({
    name: "tier_recommend",
    title: "Suggest a support tier",
    describe: "Suggests the RFP's support tier from its decision package, in a background run; a person confirms the tier.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => stepPreview(db, i.rfp_id, "tier_recommendation"),
    lasting: "The suggestion runs a model, charged to you, and replaces the tier suggestion the Decision page shows.",
    run: runStep("tier_recommendation"),
  }),

  bid_decision_record: defineAction({
    name: "bid_decision_record",
    title: "Decide whether to pursue an RFP",
    describe: "Records a person's pursue decision with their rationale and what happens next.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: decisionInput,
    person: decisionPerson,
    form: "pursue",
    preview: (i, { db }) => decisionPreview(db, i, "record"),
    refresh: rfpAndToday,
    run: decide("record"),
  }),

  /** D-091: a new row, the old one kept. */
  bid_decision_revise: defineAction({
    name: "bid_decision_revise",
    title: "Change a pursue decision already recorded",
    describe: "Records a super admin's revision of the pursue decision in force, keeping the earlier one on the record.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    back: { act: "bid_decision_revise" },
    input: decisionInput,
    person: decisionPerson,
    form: "pursue",
    preview: (i, { db }) => decisionPreview(db, i, "revise"),
    refresh: rfpAndToday,
    run: decide("revise"),
  }),

  /** Rule 12: work starts before the decision, under a cap in hours. */
  pre_decision_authorize: defineAction({
    name: "pre_decision_authorize",
    title: "Authorize work before the decision",
    describe: "Records a person's authorization to start work before the bid decision, under a cap in hours.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      effort_cap_hours: z.number({ error: "Enter a cap in hours, above zero." }).positive({ error: "Enter a cap in hours, above zero." }),
      // Unnamed: the opportunity owner, else the person authorizing.
      escalation_owner_id: z.string().default(""),
      rationale: z.string().trim().default("").describe("Why the work starts before the decision, in the person's words, or an empty string (D-545: optional)."),
    }),
    person: [
      { name: "effort_cap_hours", label: "Hours allowed before the decision", kind: "number", required: true },
      { name: "escalation_owner_id", label: "Escalation owner", kind: "choice" },
      { name: "rationale", label: "Rationale" },
    ],
    preview: (i, { db }) => preDecisionPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said =>
      attempt(() => {
        const result = authorizePreDecisionWork(db, {
          rfp_id: i.rfp_id,
          authorized_by: principal.actor_id,
          effort_cap_hours: i.effort_cap_hours,
          escalation_owner_id: i.escalation_owner_id || undefined,
          rationale: i.rationale,
          correlation_id: principal.correlation_id,
        });
        return `${result.authorization.effort_cap_hours} hours authorized. The RFP now reads work started, decision pending.`;
      }),
  }),
};
