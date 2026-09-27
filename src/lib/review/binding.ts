import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";
import { currentJevModel, judgePromptHash } from "@/lib/ai-gateway/judge";
import { ai_runs } from "@/lib/domain/schema";
import { advisory, readChoice, readNoul } from "@/lib/ai-gateway/judge-read";
import { plainText } from "@/lib/text/rich";
import { COVERAGE_JUDGE_QUESTION, type CoverageRead } from "@/lib/draft/coverage";
import { CONTENT_DOMAIN_KEYWORDS, domainDescription } from "@/lib/retrieve/domains";

/**
 * D-044. Jev reads whether a draft commits TSI to something the buyer could hold it to, so
 * the answers that bind TSI are reviewed first. One `noul` over the requirement and the draft,
 * asked beside the coverage read when the citations are checked, and logged in `ai_runs` like
 * every judge call; the review queue finds a TypeSafe read again by its prompt hash, so
 * ordering costs no call.
 *
 * Checked live before building: drafts stating a fee, a service level with credits, insurance
 * limits, breach notice, FDCPA compliance or an accepted indemnity read 0.89 to 0.95; company
 * history, offices, culture, an org chart, training and awards read 0.05 to 0.49. Asked on the
 * requirement alone the gap was narrower (0.48 against 0.28), so the draft is read.
 */

export const BINDING_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "binding",
  question: "Does this draft commit TSI to something the buyer could hold it to, such as a price, a deadline, a service level, or a legal, insurance or security term?",
};

/** Drafts are long; the commitments sit in the text, not its tail. */
const ANSWER_CHARS = 4000;

const bindingState = (requirement: string, answer: string) => ({ requirement, draft: plainText(answer).slice(0, ANSWER_CHARS) });

/** The `prompt_hash` a TypeSafe read of this pair is logged under. */
export const bindingPromptHash = (requirement: string, answer: string) => judgePromptHash(bindingState(requirement, answer), [BINDING_QUESTION]);

export interface BindingRead {
  probability: number;
  calibrated: boolean;
  usage: TokenUsage;
}

/**
 * Jev audit step 6. Coverage and commits-TSI read the same requirement and draft, so they are one
 * request with two questions. Measured before switching (12 requirement and draft pairs, live Jev):
 * each answer read together landed within 0.06 of its read alone, most within 0.02. The draft is
 * clipped at 12,000 characters for both, far inside Jev's context.
 */
const DOMAINS = Object.keys(CONTENT_DOMAIN_KEYWORDS);
const NO_SUBJECT = "none";

/**
 * Jev audit step 9. The drafter used to name the reviews an answer needs in its own words, and an
 * expert's packet only found the answer when those words happened to contain their subject area.
 * Jev now picks the area from the same list the experts are mapped to, in the same request.
 * Measured before adding it (12 pairs, live Jev): coverage and commits-TSI moved at most 0.06 with
 * the third question, and every pick was the right area.
 */
export const REVIEW_SUBJECT_QUESTION: JudgeQuestion = {
  kind: "choice",
  id: "review",
  question: "Whose subject area is this answer? Its owner checks it before it goes out.",
  options: [...DOMAINS, NO_SUBJECT],
  descriptions: { ...Object.fromEntries(DOMAINS.map((d) => [d, domainDescription(d)])), [NO_SUBJECT]: "none of these subject areas" },
};

export const DRAFT_QUESTIONS: JudgeQuestion[] = [COVERAGE_JUDGE_QUESTION, BINDING_QUESTION, REVIEW_SUBJECT_QUESTION];
const DRAFT_CHARS = 12_000;
const draftState = (requirement: string, answer: string) => ({ requirement, draft: plainText(answer).slice(0, DRAFT_CHARS) });
/** The `prompt_hash` the joint read of this pair is logged under. */
export const draftReadHash = (requirement: string, answer: string) => judgePromptHash(draftState(requirement, answer), DRAFT_QUESTIONS);

export interface DraftRead {
  coverage: CoverageRead | null;
  binding: BindingRead | null;
  /** The subject area whose owner checks the answer, when Jev picked one. */
  review?: { domain: string; probability: number; calibrated: boolean } | null;
}

/** One request for both reads. Advisory: when the judge is unavailable neither read exists. */
export async function draftCheck(gateway: Pick<AiGateway, "judge">, requirement: string, answer: string, opts: { rfp_id: string | null; correlation_id: string }): Promise<DraftRead> {
  const result = await advisory(() => gateway.judge(draftState(requirement, answer), DRAFT_QUESTIONS, { ...opts, cache: true, feature: "draft_read" }));
  if (!result) return { coverage: null, binding: null };
  const read = (id: string, usage: TokenUsage) => {
    const probability = readNoul(result, id);
    return probability === null ? null : { probability, calibrated: result.calibrated, usage };
  };
  // The request's usage is counted once, on the coverage read.
  const none = { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 };
  const coverage = read("coverage", result.usage);
  const pick = readChoice(result, "review");
  const review = pick && DOMAINS.includes(pick.choice) ? { domain: pick.choice, probability: pick.probability, calibrated: result.calibrated } : null;
  return { coverage, binding: read("binding", coverage ? none : result.usage), review };
}

/** Advisory: when the judge is unavailable there is no read and the answer keeps its place. */
export async function bindingCheck(
  gateway: Pick<AiGateway, "judge">,
  requirement: string,
  answer: string,
  opts: { rfp_id: string | null; correlation_id: string },
): Promise<BindingRead | null> {
  return (
    (await advisory(async () => {
      const result = await gateway.judge(bindingState(requirement, answer), [BINDING_QUESTION], { ...opts, cache: true, feature: "binding" });
      const probability = readNoul(result, "binding");
      return probability === null ? null : { probability, calibrated: result.calibrated, usage: result.usage };
    })) ?? null
  );
}

/**
 * The stored read per key, from `ai_runs`, of these very words. Backlog M3: an edited version
 * never borrows the read of the version it came from. Until its own read lands it has none, so
 * it isn't marked as committing TSI and bulk approve leaves it out. Words read before (a
 * restored version) keep their read, because it is theirs.
 */
export function storedBinding(db: Db, entries: Array<{ key: string; requirement: string; answer: string }>): Map<string, number> {
  // Jev audit step 6: the joint read first; a read made before it (binding alone) still counts.
  const joint = entries.map((e) => draftReadHash(e.requirement, e.answer));
  const alone = entries.map((e) => bindingPromptHash(e.requirement, e.answer));
  const all = [...new Set([...joint, ...alone])];
  const out = new Map<string, number>();
  if (!all.length) return out;
  const found = new Map<string, number>();
  const current = currentJevModel(db);
  const rows = db
    .select({ hash: ai_runs.prompt_hash, output: ai_runs.output })
    .from(ai_runs)
    // Jev audit: like storedJudgeRead, a read from an older Jev doesn't count once a newer one answers.
    .where(and(inArray(ai_runs.prompt_hash, all), eq(ai_runs.status, "ok"), ...(current ? [eq(ai_runs.model_id, current)] : [])))
    .orderBy(desc(ai_runs.generated_at))
    .all();
  for (const row of rows) {
    if (found.has(row.hash)) continue;
    const read = (row.output as { answers?: Array<{ id: string; kind: string; probability?: number }> } | null)?.answers?.find((a) => a.id === "binding");
    if (read?.kind === "noul" && typeof read.probability === "number") found.set(row.hash, read.probability);
  }
  entries.forEach((e, i) => {
    const p = found.get(joint[i]) ?? found.get(alone[i]);
    if (p !== undefined) out.set(e.key, p);
  });
  return out;
}
