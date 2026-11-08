import { expertQuestionText } from "@/lib/governance/expert-text";
import { expertStatementsFor } from "./statements";
import { withCurrentProof } from "@/lib/governance/registry";
import { asksAboutGate } from "./gate-verdicts";
import { and, desc, eq, gt } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { ownedDomains } from "./sme";
import type { ReviewRequestRow } from "./review-links";
import { plainText, rowsAsWords } from "@/lib/text/rich";
import { labelFixer } from "@/lib/rfp/source-label";
import { leadInOf } from "@/lib/write/lead-in";
import { isUntouchedAi } from "@/lib/draft/authorship";
import { rowName } from "@/lib/extract/row-name-db";

/**
 * What one review link may show: its own target at its own version, the question it
 * answers, and the frozen sources behind it. Nothing else in the library or the RFP.
 */
/**
 * D-433: the question's place on an expert page. A row with the buyer's number shows that number. A row without one
 * shows "after 1.02", muted (`signet_named`), and nothing when no number is above it. A deliberate exception to one
 * name everywhere (Design, 8 Nov): Signet's letters could read as the buyer's own label, and a bare "1.02" as a second
 * 1.02. The expert answers inside the item, with the question's words on the page.
 */
export function packetName(db: Db, r: { rfp_id: string; requirement_id: string; source_label: string | null; ordinal: number }): { label: string | null; signet_named: boolean } {
  const own = labelFixer(db, r.rfp_id)(r.source_label);
  if (own) return { label: own, signet_named: false };
  const name = rowName(db, r);
  return { label: name.includes(" · ") ? `after ${name.split(" · ")[0]}` : null, signet_named: true };
}

export function reviewPacketFor(db: Db, request: ReviewRequestRow) {
  const reviewer = db.select().from(people).where(eq(people.person_id, request.reviewer_person_id)).get() ?? null;
  const rfp = request.rfp_id ? (db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, request.rfp_id)).get() ?? null) : null;
  const domains = ownedDomains(db);

  if (request.target_type === "content_item") {
    const item = db.select().from(content_items).where(eq(content_items.content_item_id, request.target_id)).get();
    return {
      reviewer,
      rfp: null,
      domains,
      requirement: null,
      answer: item ? { title: item.title, text: item.content_text_or_reference, version: item.version as number | null, claims: [], flags: [], untouched_ai: false } : null,
      sources: [] as Array<{ rank: number; content_item_id: string; title: string; trust_status: string; excerpt: string }>,
      characterLimit: null as number | null,
    };
  }

  const answer = db.select().from(response_items).where(eq(response_items.response_item_id, request.target_id)).get();
  const requirement = answer ? (db.select().from(requirements).where(eq(requirements.requirement_id, answer.requirement_id)).get() ?? null) : null;
  let frozen: ReturnType<typeof frozenSourcesFor> | null = null;
  try {
    frozen = answer?.retrieval_snapshot_id ? frozenSourcesFor(db, answer.retrieval_snapshot_id) : null;
  } catch {
    // Old drafts may point at a snapshot that was never recorded; the page says so.
  }
  return {
    reviewer,
    rfp: rfp && { rfp_name: rfp.rfp_name, issuer_name: rfp.issuer_name, submission_deadline: rfp.submission_deadline, submission_timezone: rfp.submission_timezone },
    domains,
    requirement: requirement && { ...packetName(db, requirement), text: rowsAsWords(requirement.requirement_text), lead_in: leadInOf(db, requirement.rfp_id, requirement.requirement_id) },
    // The version under review is the latest and still the drafter's words.
    answer: answer ? { title: null, text: answer.response_text, version: answer.version, claims: answer.claims, flags: withCurrentProof(db)(answer.governance_flags), untouched_ai: isUntouchedAi(db, answer.response_item_id) } : null,
    sources: (frozen?.used ?? []).map((s) => ({ rank: s.rank, content_item_id: s.content_item_id, title: s.title, trust_status: s.trust_status, excerpt: plainText(s.body).slice(0, 2000) })),
    characterLimit: requirement?.character_limit ?? null,
  };
}

export type ReviewPacket = ReturnType<typeof reviewPacketFor>;

/**
 * What an expert's question link shows: the drafted question, the buyer's question it
 * serves, and the answer so far when there is one. Nothing else in the RFP or the library.
 */
export function expertQuestionFor(db: Db, request: ReviewRequestRow) {
  const reviewer = db.select().from(people).where(eq(people.person_id, request.reviewer_person_id)).get() ?? null;
  const question = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, request.target_id)).get() ?? null;
  const rfp = request.rfp_id ? (db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, request.rfp_id)).get() ?? null) : null;
  const requirement = question?.requirement_id ? (db.select().from(requirements).where(eq(requirements.requirement_id, question.requirement_id)).get() ?? null) : null;
  const draft = requirement ? db.select().from(response_items).where(eq(response_items.requirement_id, requirement.requirement_id)).orderBy(desc(response_items.version)).get() : undefined;
  // D-210: a rewording after this link was made, so the expert knows the words moved since the email they may have.
  const reworded = question
    ? db
        .select({ at: workflow_events.event_at })
        .from(workflow_events)
        .where(and(eq(workflow_events.event_type, "sme_question.words_changed"), eq(workflow_events.related_object_id, question.sme_question_id), gt(workflow_events.event_at, request.created_at)))
        .orderBy(desc(workflow_events.sequence))
        .get()
    : undefined;
  return {
    reviewer,
    rfp: rfp && { rfp_name: rfp.rfp_name, submission_deadline: rfp.submission_deadline, submission_timezone: rfp.submission_timezone },
    question: question && {
      subject: expertQuestionText(question.subject),
      body: expertQuestionText(question.body),
      answer_text: question.answer_text,
      answered_at: question.answered_at,
      updated_at: reworded?.at ?? null,
      // D-271: a gate asks "Can TSI meet this?", and the expert says so for themselves.
      gate: asksAboutGate(db, question),
      verdict: question.verdict ?? null,
      // D-338: the statements to check, with no source words; a gate has none.
      statements: expertStatementsFor(db, question.sme_question_id),
    },
    requirement: requirement && { ...packetName(db, requirement), text: requirement.requirement_text, lead_in: leadInOf(db, requirement.rfp_id, requirement.requirement_id) },
    draft: draft ? { text: draft.response_text, version: draft.version } : null,
  };
}
