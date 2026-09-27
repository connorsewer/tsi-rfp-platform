import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { requirements } from "@/lib/domain/schema";
import { rfpLob } from "@/lib/people/directory";
import { CONTENT_DOMAIN_KEYWORDS, domainDescription } from "@/lib/retrieve/domains";
import { mapLimit } from "@/lib/concurrency";
import { defaultOwnerFor, type JudgedSubject } from "./owners";

/**
 * D-026. Jev reads the subject area of the unassigned questions the keyword table can't
 * place ("Describe your escalation process for consumer disputes" names no keyword), so
 * "Fill from domain owners" can route them. One judge call carries up to twenty questions,
 * the way the reranker batches candidates. Advisory: with no judge, the keyword fill runs alone.
 */

const DOMAINS = Object.keys(CONTENT_DOMAIN_KEYWORDS);
const NONE = "none";
const PER_CALL = 20;

const OPTIONS = [...DOMAINS, NONE];
const DESCRIPTIONS = { ...Object.fromEntries(DOMAINS.map((d) => [d, domainDescription(d)])), [NONE]: "none of these subject areas" };

export async function judgeSubjects(db: Db, gateway: Pick<AiGateway, "judge">, rfp_id: string, correlation_id: string): Promise<Map<string, JudgedSubject>> {
  const lob = rfpLob(db, rfp_id);
  const unplaced = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), isNull(requirements.proposed_domain_owner_id)))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((q) => defaultOwnerFor(db, q, { lob }) === null);

  const batches: (typeof unplaced)[] = [];
  for (let i = 0; i < unplaced.length; i += PER_CALL) batches.push(unplaced.slice(i, i + PER_CALL));

  const out = new Map<string, JudgedSubject>();
  await mapLimit(batches, 4, async (batch) => {
    const questions: JudgeQuestion[] = batch.map((_, i) => ({
      kind: "choice",
      id: `q${i + 1}`,
      question: `Which subject area does RFP question q${i + 1} belong to?`,
      options: OPTIONS,
      descriptions: DESCRIPTIONS,
    }));
    try {
      const result = await gateway.judge({ questions: batch.map((q, i) => ({ id: `q${i + 1}`, text: q.requirement_text })) }, questions, { rfp_id, correlation_id, feature: "subject_route" });
      for (const answer of result.answers) {
        if (answer.kind !== "choice" || answer.choice === NONE || !DOMAINS.includes(answer.choice)) continue;
        const q = batch[Number(answer.id.slice(1)) - 1];
        if (q) out.set(q.requirement_id, { domain: answer.choice, probability: answer.probabilities[answer.choice] ?? 0, calibrated: result.calibrated });
      }
    } catch {
      // Judge unavailable. These questions stay with the keyword fill.
    }
  });
  return out;
}
