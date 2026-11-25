import { REMINDERS } from "@/lib/export/reminders";
import type { ChecklistItem } from "@/lib/export/submission";
import { submissionPage } from "@/lib/export/submission-page";
import { readinessLead } from "@/lib/rfp/open-work-cards";
import { isClosed, isDone } from "@/lib/rfp/lifecycle";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { linesOf } from "./lines";

/** Readiness lines that name the buyer's forms and files. */
const NAMES_BUYER_FILES = new Set(["required_artifacts", "pricing_form", "signed_forms"]);
/** D-417: the reminders only a person marks done. */
const REMINDER_KEYS: ReadonlySet<string> = new Set(REMINDERS);

/**
 * Submit › Checklist: readiness, the list of mandatory requirements (D-030, D-332), the authorization and the receipt. This app never submits.
 * `compliance_matrix` is a deprecated alias of `mandatory_requirements` with the same data, kept for agent reads (AGENT_ACCESS) written before D-332.
 */
export const submissionView = defineView({
  route: "/rfps/[rfp_id]/submission",
  title: "Checklist",
  read: ({ db, params }) => {
    const p = submissionPage(db, params.rfp_id);
    if (!p) return null;
    const name = (id: string | null | undefined) => (id ? actorName(id, p.roster) : null);
    // Sent or closed: the checklist is a record, so its rows say only their own state.
    const record = isClosed(p.rfp.lifecycle_state) || isDone(p.rfp.lifecycle_state);
    const check = (i: ChecklistItem) => ({
      key: i.key,
      label: i.label,
      // Met only because there is nothing to check yet reads "not yet".
      status: i.vacuous ? "not_yet" : i.ok ? "met" : i.unchecked ? "not_checked" : "not_met",
      blocking: i.blocking,
      // D-481 step 4: an open row leads with open work's sentence, as Checklist shows it.
      detail: NAMES_BUYER_FILES.has(i.key) ? outside("buyer_file", readinessLead(i, i.detail, p.lineWords, record)) : readinessLead(i, i.detail, p.lineWords, record),
      confirmed: i.confirmed ? { by: name(i.confirmed.by), at: i.confirmed.at, note: i.confirmed.note } : null,
      // Only on advisory rows, so a view with none reads as before.
      ...(i.advisory ? { advisory: true } : {}),
      ...(REMINDER_KEYS.has(i.key) ? { marked_by: "A person presses Mark done on this page. Ask never marks it done." } : {}),
    });
    const { qa, authorization: a, receipt: r, outcome } = p;
    // A form the matrix lists isn't a requirement, so its name stays the buyer's.
    const lines = linesOf(db, p.matrix.rows.map((m) => m.id));
    const mandatory_requirements = {
      met: p.matrix.met,
      rows: p.matrix.rows.map((m) => ({ id: m.id, ref: m.ref, requirement: lines.line(m.id, m.requirement), type: m.type, where: m.where, limit: m.limit, state: m.state, note: m.note })),
      placements_suggested: Object.values(p.placements.suggested).map((s) => ({ requirement_id: s.requirement_id, where: s.where, probability: s.probability ?? null })),
      placements_running: p.placements.running,
    };
    return {
      readiness: { met: p.met, of: p.counted.length, blocking_unmet: p.unmet.length, checks: p.checklist.map(check) },
      mandatory_requirements,
      // Deprecated alias of mandatory_requirements (D-332), the same data under its old name, so agent reads written before the rename keep working.
      compliance_matrix: mandatory_requirements,
      final_qa: { state: qa.state, signed_off_by: qa.state === "signed_off" ? name(qa.signed_off_by) : null, signed_off_at: qa.state === "signed_off" ? qa.signed_off_at : null },
      // D-151: the Submit checks under Readiness, until the submission is authorized, each by the key and stage that confirm it.
      submit_checks:
        p.submitCard && !a
          ? { stage: p.submitCard.stage, title: p.submitCard.title, ask_how_submitted: p.submitCard.ask_method, checks: p.submitCard.checks.map((c) => ({ key: c.key, label: c.label, done: c.done, not_applicable: c.not_applicable, by: c.who, note: c.note })) }
          : null,
      authorization: a
        ? { by: name(a.authorized_by), at: a.authorized_at, method: a.submission_method, package_version: a.package_version, checksum: a.package_checksum, conditions: a.conditions }
        : null,
      receipt: r
        ? { by: name(r.submitted_by), at: r.submitted_at, method: r.submission_method, confirmation: r.confirmation_type, confirmation_id: r.confirmation_identifier, delivery: r.delivery_status, evidence: r.evidence_references }
        : null,
      outcome: outcome ? outcome.final_outcome : null,
      // A bid sent outside Signet: the final Word response someone added from the Library, matched to this RFP.
      ...(p.added.length
        ? { final_proposals_added: p.added.map((x) => ({ file: outside("word_upload", x.file), sent_on: x.sent_on, answers: x.answers, added_by: name(x.added_by), added_at: x.added_at })) }
        : {}),
      exported_files: p.files.map((f) => f.split("/").pop()!),
      next: p.next,
    };
  },
});
