import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Entity, LineOfBusiness, RfxType } from "@/lib/domain/enums";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { OUT_OF_CIRCULATION } from "@/lib/draft/library-used";
import { countedBids } from "@/lib/outcomes/outcomes";
import { entityForLine } from "@/lib/rfp/entity";
import { WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { fitText, readFit, type FitHistory, type FitText, type PastQuestionnaire } from "./fit";

/**
 * Opportunity radar, the reads behind the fit line (fit.ts). The past bids come from
 * `countedBids` (outcomes.ts), the same source as Decide's similar bids; this adds the library
 * share of past questionnaires. Whole-table selects, no model and no network, so a page loads it
 * once and reads every row against it.
 */

/** Every past bid with a counted outcome (the same ones Decide's similar bids read), and every questionnaire that went out, with its library share. */
export function loadFitHistory(db: Db): FitHistory {
  const sent = db
    .select({ rfp_id: rfp_opportunities.rfp_id, line_of_business: rfp_opportunities.line_of_business, rfx_type: rfp_opportunities.rfx_type, lifecycle_state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    // D-132: practice RFPs stay out (countedBids leaves them out too).
    .where(notPractice(rfp_opportunities.rfp_id))
    .all()
    .filter((r) => WENT_OUT_STATES.has(r.lifecycle_state));
  return { bids: countedBids(db), questionnaires: questionnaires(db, sent) };
}

/**
 * For each questionnaire that went out and was answered in the app: its questions, and how many
 * of their latest answers cite a library answer that is still in use. A question with no answer
 * counts as not backed. RFPs imported from the CRM have no questions and drop out.
 */
function questionnaires(db: Db, sent: Array<{ rfp_id: string; line_of_business: LineOfBusiness; rfx_type: RfxType | null }>): PastQuestionnaire[] {
  if (!sent.length) return [];
  const ids = sent.map((r) => r.rfp_id);
  const questions = db
    .select({ rfp_id: requirements.rfp_id, requirement_id: requirements.requirement_id })
    .from(requirements)
    .where(and(inArray(requirements.rfp_id, ids), eq(requirements.kind, "question")))
    .all();
  if (!questions.length) return [];
  const latest = new Map<string, { version: number; sources: string[] }>();
  for (const a of db
    .select({ requirement_id: response_items.requirement_id, version: response_items.version, sources: response_items.source_content_item_ids })
    .from(response_items)
    .where(inArray(response_items.rfp_id, ids))
    .all()) {
    if ((latest.get(a.requirement_id)?.version ?? 0) < a.version) latest.set(a.requirement_id, a);
  }
  const cited = [...new Set([...latest.values()].flatMap((a) => a.sources))];
  const retired = new Set(
    cited.length
      ? db
          .select({ id: content_items.content_item_id, trust: content_items.trust_status })
          .from(content_items)
          .where(inArray(content_items.content_item_id, cited))
          .all()
          .filter((c) => OUT_OF_CIRCULATION.includes(c.trust as never))
          .map((c) => c.id)
      : [],
  );
  const per = new Map<string, { questions: number; covered: number; answered: number }>();
  for (const q of questions) {
    const p = per.get(q.rfp_id) ?? { questions: 0, covered: 0, answered: 0 };
    const a = latest.get(q.requirement_id);
    p.questions += 1;
    if (a) p.answered += 1;
    if (a?.sources.some((id) => !retired.has(id))) p.covered += 1;
    per.set(q.rfp_id, p);
  }
  // A questionnaire nobody answered in the app says nothing about the library.
  return sent.flatMap((r) => {
    const p = per.get(r.rfp_id);
    return p && p.answered > 0 ? [{ rfp_id: r.rfp_id, line_of_business: r.line_of_business, rfx_type: r.rfx_type, questions: p.questions, covered: p.covered }] : [];
  });
}

/**
 * The fit line for an intake item, from what its read settled: the issuer the convert form
 * would prefill, the line of business (a Canada read means TSI Canada, with the line beside it)
 * and the RFP type.
 */
export function intakeFit(
  history: FitHistory,
  item: { issuer_name: string | null; suggested_line: string | null; line_beside: string | null; rfx_type: RfxType | null },
): FitText | null {
  const canada = item.suggested_line === "TSI_CANADA";
  const line = (canada ? item.line_beside : item.suggested_line) as LineOfBusiness | null;
  const entity: Entity | null = canada ? "TSI_CANADA" : line ? entityForLine(line) : null;
  return fitText(readFit(history, { issuer_name: item.issuer_name, entity, line_of_business: line, rfx_type: item.rfx_type }));
}
