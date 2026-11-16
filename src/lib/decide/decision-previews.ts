import { eq } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { monthDay } from "@/lib/format/date";
import { pursueWaitsOnTriage } from "@/lib/ingest/stage-checks";
import { label } from "@/lib/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { latestPackage, requireState, type DecisionPackageRow } from "./context";
import { canDecide, canPassWithoutPackage, canRevise, decisionHistory, type BidDecisionRow } from "./decision";
import { decisionRoster, pursueForm } from "./decision-view";
import { REVISED_ACT } from "./form-words";
import { latestAuthorization } from "./predecision";

/**
 * What the Decision page's always-human cards say before anyone presses them, drawn from the RFP alone and
 * never from the person's own fields, and what they read to say it. The pursue decision's card draws the page's own form
 * (`pursueForm`, as the page draws it); pre-decision work's draws the generic fields. Each refuses, in the one shape, when the
 * page wouldn't offer the act: the decision is already in force, there is none to revise, or the RFP isn't waiting on one.
 */

type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);

const rfpOf = (db: Db, rfp_id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();

/** The decision in force, in the rail's words, for a card that can't record another. */
const inForce = (final: BidDecisionRow) => `A pursue decision is already recorded on this RFP: ${quoted(label(final.decision))}. A super admin revises it on Decision until the plan starts.`;

/** What a pursue decision card stands on: the package in force, the decision in force, and the RFP's stage. */
const decisionVersions = (rfp_id: string, state: string, pkg: DecisionPackageRow | null, final: BidDecisionRow | null) => ({
  [`triage_decision_packages:${rfp_id}`]: digest(pkg?.decision_package_id ?? null),
  [`bid_decisions:${rfp_id}`]: digest(final?.bid_decision_id ?? null),
  [`rfp_state:${rfp_id}`]: state,
});

/** Which of the two pursue-decision acts: a writer records one, a super admin revises the one in force (D-091). */
export type DecisionAct = "record" | "revise";

/**
 * The pursue decision's card (`bid_decision_record`), or a super admin's revision of the decision in force
 * (`bid_decision_revise`, D-091). It reads the package the page reads, the latest, and refuses any other; it offers the
 * decisions the page offers (only no-pursue before a package exists), with the package's suggestion as the dashed mark.
 */
export function decisionPreview(db: Db, i: { rfp_id: string; decision_package_id: string | null }, act: DecisionAct): Preview {
  const rfp = rfpOf(db, i.rfp_id);
  if (!rfp) return nope("That RFP cannot be found.");
  const pkg = latestPackage(db, i.rfp_id);
  const final = decisionHistory(db, i.rfp_id)[0] ?? null;
  const named = i.decision_package_id?.trim() || null;
  if (named !== (pkg?.decision_package_id ?? null))
    return nope(pkg ? "That is not the RFP's latest decision package. Read Decision again for its id." : "No decision package yet, so there is none to name. A no-pursue is recorded without one.");
  const state = rfp.lifecycle_state;
  if (act === "revise") {
    if (!final) return nope("There is no decision to revise yet. Record one first.");
    if (canDecide(state)) return nope(`${quoted(label(final.decision))} leaves the RFP waiting on its pursue decision. Record the decision rather than revise it.`);
    if (!canRevise(state)) return nope("The plan has started, so the decision cannot be revised here. Close the RFP, or reopen it, from its details.");
  } else if (pkg ? !canDecide(state) : !!final || !canPassWithoutPackage(state)) {
    return nope(final ? inForce(final) : "No pursue decision is open on this RFP yet.");
  }

  const form = pursueForm({ pkg, roster: decisionRoster(db) });
  const from = pkg ? `, from its decision package of ${monthDay(pkg.generated_at)}` : " without a decision package";
  // The page's note above its form: a pursue rests on the Triage checks (D-151), so the card says so before the person picks one.
  const waits = pkg && pursueWaitsOnTriage(db, i.rfp_id) ? "A pursue waits on the Triage checks. Confirm them on Triage › Files and checks; a no-pursue does not." : null;
  return {
    says: act === "revise"
      ? `Record a revised pursue decision on ${rfp.rfp_name} in place of ${quoted(label(final!.decision))}, which stays on the record${from}, under your name`
      : pkg
        ? `Record the pursue decision on ${rfp.rfp_name}${from}, under your name`
        : // Before a package exists the page records only a no-pursue, so the card says that is all pressing can do.
          `Record a no-pursue decision on ${rfp.rfp_name}${from}, under your name`,
    shows: {
      rfp: rfp.rfp_name,
      package: pkg && { version: pkg.version, generated_at: pkg.generated_at, suggested: pkg.recommended_decision },
      in_force: final && { decision: final.decision, decided_at: final.decided_at },
      ...(waits ? { waits } : {}),
    },
    versions: decisionVersions(i.rfp_id, state, pkg, final),
    offers: {
      // Nothing is picked: the package's suggestion is the page's dashed "suggested" mark.
      decision: { options: form.decisions.map((d) => ({ value: d, label: label(d) })), suggested: form.systemRecommendation },
      decision_owner_id: { options: form.executives.map((p) => ({ value: p.id, label: p.title ? `${p.name}, ${p.title}` : p.name })) },
      // The page lists the package's sections as evidence; with no package there are none to tick.
      evidence_reference_ids: form.evidence.length ? { options: form.evidence } : { asked: false },
    },
    form: { ...form, ...(act === "revise" ? { actLabel: REVISED_ACT } : {}), ...(waits ? { waits } : {}) },
  };
}

/**
 * Work before the decision (`pre_decision_authorize`, BR-006): offered only while the RFP waits on its decision with no work
 * authorized. The cap the page starts from is the policy's, the app's own figure; the person writes theirs. The page names no
 * escalation owner, so the card doesn't either: the run takes the RFP's opportunity owner, else the person authorizing.
 */
export function preDecisionPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = rfpOf(db, i.rfp_id);
  if (!rfp) return nope("That RFP cannot be found.");
  const auth = latestAuthorization(db, i.rfp_id);
  const final = decisionHistory(db, i.rfp_id)[0] ?? null;
  if (rfp.lifecycle_state !== "decision_pending") {
    if (rfp.lifecycle_state === "work_started_decision_pending" && auth)
      return nope(`Work before the decision is already authorized on this RFP: ${auth.effort_cap_hours} hours, by ${actorName(auth.authorized_by)}.`);
    if (final) return nope(`A pursue decision is already recorded on this RFP: ${quoted(label(final.decision))}. No work waits on it.`);
    try {
      requireState(rfp, ["decision_pending"], "Pre-decision work authorization");
    } catch (err) {
      return nope((err as Error).message);
    }
  }
  const cap = policy.decision.pre_decision_effort_cap_hours;
  return {
    says: `Authorize work on ${rfp.rfp_name} before its pursue decision, under your name`,
    shows: {
      rfp: rfp.rfp_name,
      cap_hours: cap.value,
      cap_pending_approval: cap.status === "pending_approval",
      permitted: policy.decision.pre_decision_permitted_task_types.value,
      prohibited: policy.decision.pre_decision_prohibited_task_types.value,
    },
    versions: {
      [`rfp_state:${i.rfp_id}`]: rfp.lifecycle_state,
      [`pre_decision_work_authorizations:${i.rfp_id}`]: digest(auth?.authorization_id ?? null, auth?.status ?? null),
      [`bid_decisions:${i.rfp_id}`]: digest(final?.bid_decision_id ?? null),
    },
    offers: {
      // The page starts the cap at the policy's hours; the card shows them as the app's figure and fills nothing in.
      effort_cap_hours: { suggested: String(cap.value) },
      escalation_owner_id: { asked: false },
    },
  };
}
