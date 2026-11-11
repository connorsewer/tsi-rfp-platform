import { eq } from "drizzle-orm";
import { z } from "zod";
import { intake_events } from "@/lib/domain/schema";
import { decisionView } from "@/lib/decide/decision-view";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { finalQaStatus } from "@/lib/rfp/final-qa-status";
import { submissionChecklist } from "@/lib/export/submission";
import { classificationFailures, duplicateCandidates, intakeDetail, stagedText } from "@/lib/intake/intake";
import { decisionItem, intakeList } from "@/lib/intake/intake-view";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { lossThemes } from "@/lib/outcomes/lessons";
import { trackRecord } from "@/lib/outcomes/outcomes";
import { buyerQa, type BuyerQuestionRow } from "@/lib/rfp/buyer-questions";
import { contractTerms } from "@/lib/write/contract-positions";
import { define, untrusted, type Op } from "./ops";

/**
 * D-122. Reads for the stages the first agent surface (D-079) didn't reach: Intake, the buyer
 * Q&A log, the addenda to check, the decision package with similar bids, contract positions,
 * the compliance matrix and final QA. Each wraps the function its page reads, so an agent sees what a person sees.
 * All are read-lane: none records a decision, sends a question or signs anything off.
 * Anything a buyer wrote (subjects, notes, attachments, requirement text, their answers, file
 * names) goes out fenced, and so does what a model summarized from it.
 */

const rfpLink = (rfp_id: string, page: string) => `/rfps/${rfp_id}/${page}`;

function buyerQuestion(q: BuyerQuestionRow) {
  return {
    buyer_question_id: q.buyer_question_id,
    requirement_id: q.requirement_id,
    label: q.label,
    status: q.status,
    // TSI wrote the question; the buyer wrote the answer and named the file it came in.
    question: q.question_text,
    answer: untrusted(q.answer_text),
    answered_at: q.answered_at,
    answer_came_in: untrusted(q.source_name),
    drafted_answer_to_recheck: q.drafted_response_item_id,
  };
}

export const STAGE_READ_OPS: Op[] = [
  define({
    name: "list_intake",
    title: "List Intake",
    description:
      "What arrived in Intake: each item's subject, sender, what the classifier read, the suggested outcome and how bids like it went. Open items (no outcome recorded) by default. Read one in full with get_intake.",
    kind: "read",
    input: {
      only: z.enum(["open", "all"]).optional().describe("Default open."),
      limit: z.number().int().min(1).max(100).optional(),
    },
    run: ({ db }, { only = "open", limit = 25 }) =>
      intakeList(db)
        .filter((r) => only === "all" || r.open)
        .slice(0, limit)
        .map((r) => ({
          intake_event_id: r.id,
          received: r.received,
          subject: untrusted(r.subject),
          sender: untrusted(r.sender),
          channel: r.channel,
          demo: r.demo,
          classification: r.classification,
          classifier_failed: r.failed,
          confidence: r.confidence,
          recommended_action: r.recommended_action,
          duplicate_of: r.duplicate_of,
          outcome: r.review_outcome,
          routed_to: r.routed_to,
          converted_to: r.converted ? { rfp_id: r.converted.id, name: untrusted(r.converted.name) } : null,
          fit: r.fit,
          open_in_app: `/intake/${r.id}`,
        })),
  }),
  define({
    name: "get_intake",
    title: "Get an Intake item",
    description:
      "One Intake item in full: the notes and attached text, the classifier's read and reasons, the suggested outcome and line of business, the RFP it looks like an addendum to, possible duplicates, how bids like it went, and the draft RFP fields a person would convert it with. Recording the outcome stays with a person in Intake.",
    kind: "read",
    input: { intake_event_id: z.string() },
    run: ({ db }, { intake_event_id }) => {
      const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
      if (!row) return { error: `No Intake item ${intake_event_id}.` };
      const failed = classificationFailures(db).has(intake_event_id);
      const item = decisionItem(db, row, failed);
      const detail = intakeDetail(db, intake_event_id);
      return {
        intake_event_id,
        received: row.received_datetime,
        channel: row.source_channel,
        subject: untrusted(row.subject_line),
        sender: untrusted(row.sender_name),
        portal: row.portal_url ? untrusted(`${row.portal_name ?? ""} ${row.portal_url}`.trim()) : null,
        notes: untrusted(detail.notes),
        files: detail.files.map((f) => untrusted(f.original_filename)),
        attached_text: untrusted(stagedText(detail.files, 6000)),
        read: {
          classification: row.classification,
          classifier_failed: failed,
          confidence: row.recommendation_confidence,
          recommended_action: row.recommended_action,
          // A model's reasons, read from the buyer's words: fenced like them.
          rationale: untrusted(row.recommendation_rationale),
          suggested_outcome: item.suggestedOutcome,
          suggested_line: item.suggestedLob,
          line_beside: item.lineBeside,
        },
        addendum_for: item.addendumFor
          ? { rfp_id: item.addendumFor.rfp_id, name: untrusted(item.addendumFor.rfp_name), issuer: untrusted(item.addendumFor.issuer_name), why: untrusted(item.addendumFor.why) }
          : null,
        duplicates: duplicateCandidates(db, intake_event_id).map((d) => ({
          intake_event_id: d.intake_event_id,
          subject: untrusted(d.subject_line),
          received: d.received_datetime,
          reason: d.reason,
        })),
        fit: item.fit,
        convert_prefill: {
          rfp_name: untrusted(item.convert.rfp_name),
          issuer_name: untrusted(item.convert.issuer_name),
          solicitation_number: untrusted(item.convert.solicitation_number),
          rfx_type: item.convert.rfx_type || null,
          due: item.convert.due || null,
          due_said: untrusted(item.convert.due_said),
        },
        outcome: row.review_outcome ? { outcome: row.review_outcome, by: row.reviewed_by, at: row.reviewed_at, rfp_id: row.converted_rfp_id } : null,
        open_in_app: `/intake/${intake_event_id}`,
      };
    },
  }),
  define({
    name: "get_buyer_qa",
    title: "Get the buyer Q&A log",
    description:
      "An RFP's questions to the buyer: drafts not yet sent, sent and waiting, and the buyer's answers (newest first) with the drafted answer each could change; plus the addenda that arrived and whether someone checked them. Sending questions stays with a person.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) => {
      const qa = buyerQa(db, rfp_id);
      return {
        questions_deadline: qa.questions_deadline,
        submission_deadline: qa.submission_deadline,
        drafts: qa.drafts.map(buyerQuestion),
        sent: qa.sent.map(buyerQuestion),
        answered: qa.answered.map(buyerQuestion),
        withdrawn: qa.withdrawn,
        addenda: qa.addenda.map((a) => ({ package_item_id: a.package_item_id, name: untrusted(a.name), added_at: a.added_at, checked: a.checked })),
        open_in_app: rfpLink(rfp_id, "qa"),
      };
    },
  }),
  define({
    name: "get_addenda",
    title: "Get the addenda to check",
    description:
      "Files that arrived after an RFP's questions were read and that nobody has checked yet, each with the questions it mentions (and the drafted answers that need another look) and any new deadline it states. Applying them and marking them checked stay with a person.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) =>
      addendaToCheck(db, rfp_id).map((a) => ({
        package_item_id: a.package_item_id,
        name: untrusted(a.name),
        added_at: a.added_at,
        mentions: a.mentions.map((m) => ({
          requirement_id: m.requirement_id,
          label: m.label,
          excerpt: untrusted(m.excerpt),
          answer_status: m.answer_status,
          response_item_id: m.response_item_id,
          found_by: m.by ?? "label",
        })),
        new_dates: a.dates.map((d) => ({ field: d.field, current: d.current, proposed: d.proposed, excerpt: untrusted(d.excerpt) })),
        drafted_answers_to_recheck: a.drafted,
        open_in_app: rfpLink(rfp_id, "package"),
      })),
  }),
  define({
    name: "get_decision_package",
    title: "Get the decision package",
    description:
      "What the pursue decision rests on: the latest decision package (recommendation, confidence, gate, attractiveness, feasibility and risk summaries, what's missing), similar past bids and how they went, what the losses were lost on, and decisions already recorded. The decision itself stays with a person.",
    kind: "read",
    input: { rfp_id: z.string(), similar: z.number().int().min(1).max(20).optional().describe("Similar bids to list. Default 6.") },
    run: ({ db }, { rfp_id, similar = 6 }) => {
      const v = decisionView(db, rfp_id);
      if (!v) return { error: `No RFP ${rfp_id}.` };
      const record = trackRecord(db, rfp_id, Infinity);
      const pkg = v.pkg;
      return {
        rfp_id,
        stage: v.rfp.lifecycle_state,
        // The package is a model's read of the buyer's documents, so its prose is fenced.
        package: pkg
          ? {
              version: pkg.version,
              generated_at: pkg.generated_at,
              recommended_decision: pkg.recommended_decision,
              recommended_tier: pkg.recommended_support_tier,
              confidence: pkg.recommendation_confidence,
              decision_due_at: pkg.decision_due_at,
              executive_summary: untrusted(pkg.executive_summary),
              package_completeness: untrusted(pkg.package_completeness_summary),
              gates: untrusted(JSON.stringify(pkg.gate_summary)),
              attractiveness: untrusted(JSON.stringify(pkg.attractiveness_summary)),
              feasibility: untrusted(JSON.stringify(pkg.delivery_feasibility_summary)),
              risks: untrusted(JSON.stringify(pkg.risk_summary)),
              missing_information: pkg.missing_information.map((m) => untrusted(m)),
              assumptions: pkg.material_assumptions.map((m) => untrusted(m)),
              dimension_scores: pkg.dimension_scores,
            }
          : null,
        // TSI's own records of past bids.
        similar_bids: {
          same_buyer: record.issuer,
          same_line: record.line_of_business,
          all: record.all,
          since: record.since,
          lost_on: lossThemes(record),
          bids: record.lines.slice(0, similar).map((l) => ({
            rfp_id: l.rfp_id,
            name: l.rfp_name,
            issuer: l.issuer_name,
            outcome: l.final_outcome,
            at: l.at,
            reason: l.reason,
            what_worked: l.what_worked,
            what_to_change: l.what_to_change,
            awarded_to: l.awarded_to,
            same_buyer: l.same_issuer,
            same_line: l.same_line,
            shared_questions: l.shared_questions,
          })),
        },
        decisions: v.decisions.map((d) => ({ decision: d.decision, owner: d.decision_owner_id, decided_at: d.decided_at, rationale: d.rationale })),
        open_in_app: rfpLink(rfp_id, "decision"),
      };
    },
  }),
  define({
    name: "get_contract_terms",
    title: "Get contract terms",
    description:
      "The contract terms this RFP asks about (indemnity, insurance limits, breach notice, data residency and so on), each with the position TSI took on the same term last time, who approved it and how that bid ended. Taking an exception stays with a person.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) =>
      contractTerms(db, rfp_id).map((t) => ({
        requirement_id: t.requirement_id,
        label: t.label,
        term: t.clause.label,
        last_position: t.last
          ? {
              rfp: t.last.rfp_label,
              requirement_id: t.last.requirement_id,
              position: t.last.position,
              excerpt: t.last.excerpt,
              approved_by: t.last.approved_by,
              approved_at: t.last.approved_at,
              outcome: t.last.outcome,
            }
          : null,
        earlier_positions: t.earlier,
        exceptions_taken: t.exceptions,
      })),
  }),
  define({
    name: "get_compliance_matrix",
    title: "Get the mandatory requirements list",
    description:
      "Every requirement, instruction and required document, where the response meets it, any limit, and whether it is met, open or in trouble. blocking lists the mandatory rows that stop final QA's sign-off.",
    kind: "read",
    input: { rfp_id: z.string(), only: z.enum(["all", "not_met"]).optional().describe("Default all.") },
    run: ({ db }, { rfp_id, only = "all" }) => {
      const m = complianceMatrix(db, rfp_id);
      const row = (r: (typeof m.rows)[number]) => ({
        id: r.id,
        ref: r.ref,
        type: r.type,
        requirement: untrusted(r.requirement),
        where: r.where,
        limit: r.limit,
        state: r.state,
        note: r.note,
      });
      return {
        met: m.met,
        total: m.rows.length,
        blocking: m.blocking.map((r) => r.id),
        rows: m.rows.filter((r) => only === "all" || r.state !== "met").map(row),
        open_in_app: rfpLink(rfp_id, "submission"),
      };
    },
  }),
  define({
    name: "get_final_qa",
    title: "Get final QA",
    description:
      "Where final QA stands (not ready and why, ready, in QA, or signed off by whom) and the submission checklist, each item met or not with what's missing. Starting QA, signing off and submitting stay with a person.",
    kind: "read",
    input: { rfp_id: z.string() },
    run: ({ db }, { rfp_id }) => ({
      status: finalQaStatus(db, rfp_id),
      checklist: submissionChecklist(db, rfp_id).map((i) => ({
        key: i.key,
        label: i.label,
        ok: i.ok,
        blocking: i.blocking,
        detail: i.detail,
        not_checked_yet: i.unchecked ?? false,
        ...(i.advisory ? { advisory: true } : {}),
      })),
      open_in_app: rfpLink(rfp_id, "submission"),
    }),
  }),
];
