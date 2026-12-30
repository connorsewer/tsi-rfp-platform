import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { requirements, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import { mapLimit } from "@/lib/concurrency";
import { draftCheck } from "@/lib/review/binding";
import { reviewMentionsDomain } from "@/lib/review/packets";
import { policy } from "@/config/policy";
import { REVIEWS, routingFor } from "./confidence";
import { staleCheck } from "./freshness";
import { frozenSourcesFor } from "./sources";
import { readChoice } from "@/lib/ai-gateway/judge-read";
import { MAX_SENTENCES, answerSentences, bestPassage, bestPassageIn, passageIndex } from "./sentences";
import { APPLICATION, applicationSentences } from "./drafting-rule";

/** D-595: what a person reads under a sentence the drafter wrote as how TSI applies its practice to this buyer. */
export const APPLICATION_NOTE = "The drafter wrote this as how TSI will apply its practice to this buyer, with no source. It has no figure, date, time or standard; check that it names no system or client before it goes out.";

/**
 * WO-draft item 3. Every claim is read back against the sources it cites
 * (plan §5d). The question and the three option descriptions are verbatim from
 * the spike (docs/spikes/typesafe-citation-check-2026-09-22.md) — they are what
 * scored 11 of 12 on real Saskatchewan answers, so they are not reworded here.
 *
 * Nothing is rejected: a red flag is a flag, and a person decides.
 */

export const CITATION_QUESTION = "How does the source passage relate to the claim?";
export const CITATION_OPTIONS = ["supports", "contradicts", "says_nothing"] as const;
export const CITATION_DESCRIPTIONS: Record<string, string> = {
  supports: "The passage states the claim or directly implies that it is true",
  contradicts: "The passage states the opposite of the claim or implies it is false",
  says_nothing: "The passage does not address what the claim asserts, either way",
};

/** Review labels `routingFor` derives from the confidence profile. */
const PROFILE_REVIEWS = new Set<string>(Object.values(REVIEWS));

/** A claim whose read failed. Run checks again to read it. */
export const NOT_CHECKED = "Not checked: the read of this claim against its source did not come back. Run the checks again to read it.";

/** Judge calls in flight at once for one draft. */
const JUDGE_CONCURRENCY = 4;

/** Best-matching sources read per sentence. Two catches a disagreement without paying for every source. */
const SOURCES_PER_SENTENCE = 2;

export const CITATION_JUDGE_QUESTION: JudgeQuestion = {
  kind: "choice",
  id: "citation",
  question: CITATION_QUESTION,
  options: [...CITATION_OPTIONS],
  descriptions: CITATION_DESCRIPTIONS,
};

/** WO item 3: green needs "supports" at or above the accept line, red needs "contradicts". */
export function verdictFor(choice: string, probability: number, accept: number): GovernanceFlag["verdict"] {
  if (probability < accept) return "amber";
  if (choice === "supports") return "green";
  if (choice === "contradicts") return "red";
  return "amber";
}

/**
 * The (sentence, passage) pairs the check reads: each of the first MAX_SENTENCES sentences against
 * the passage of each of its best-matching sources. Pure; the judge-pairs sampler builds the same.
 */
export function citationPairs(sentences: string[], sliceById: Map<string, string>): Array<{ sentence: string; source_id: string; text: string; overlap: number }> {
  const sources = [...sliceById].map(([source_id, text]) => ({ source_id, index: passageIndex(text) }));
  return sentences.slice(0, MAX_SENTENCES).flatMap((sentence) =>
    sources
      .map(({ source_id, index }) => ({ source_id, ...bestPassageIn(index, sentence) }))
      .filter((c) => c.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, SOURCES_PER_SENTENCE)
      .map((c) => ({ sentence, source_id: c.source_id, text: c.text, overlap: c.overlap })),
  );
}

export interface CitationCheckResult {
  flags: GovernanceFlag[];
  /** Share of claims with a green read. 1 when `no_claims`: nothing was checked, so read `no_claims`, not this. */
  source_support: number;
  /** The draft cited nothing. Not the same as every claim failing; routing says which. */
  no_claims: boolean;
  /** The judge's read of whether the draft answers every part of the requirement. Null when it did not run. */
  requirement_coverage: number | null;
  /** Judge calls made. One per claim-source pair, one coverage read, one stale read per cited source. */
  calls: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export async function checkCitations(
  db: Db,
  gateway: AiGateway,
  response_item_id: string,
  correlation_id: string,
): Promise<CitationCheckResult> {
  const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!item) throw new Error(`checkCitations: no response item ${response_item_id}`);
  const accept = policy.drafting.citation_check_accept.value;
  // The judge reads the frozen slice the drafter read, never the live row.
  const frozen = item.retrieval_snapshot_id ? frozenSourcesFor(db, item.retrieval_snapshot_id) : null;
  const sliceById = new Map((frozen?.sources ?? []).map((s) => [s.source_object_id, s.text] as const));
  const titleById = new Map((frozen?.used ?? []).map((s) => [s.content_item_id, s.title] as const));
  const staleIds = new Set((frozen?.stale ?? []).map((s) => s.content_item_id));

  const greenClaims = new Set<string>();
  let calls = 0;
  let cost_usd = 0;
  let input_tokens = 0;
  let output_tokens = 0;
  const add = (usage: { cost_usd: number | null; input_tokens: number; output_tokens: number }) => {
    calls += 1;
    cost_usd += usage.cost_usd ?? 0;
    input_tokens += usage.input_tokens;
    output_tokens += usage.output_tokens;
  };

  // Every sentence of these words is read, not only the claims the drafter chose to
  // list, and each against the passage of a source that best matches it rather than a whole item.
  // Reads are cached by (sentence, passage), so an edit pays only for the sentences it changed.
  const sentences = answerSentences(item.response_text);
  const pairs = citationPairs(sentences, sliceById);
  const requirement = db.select({ text: requirements.requirement_text }).from(requirements).where(eq(requirements.requirement_id, item.requirement_id)).get();
  const opts = { rfp_id: item.rfp_id, correlation_id };

  type Read = { sentence: string; source_id: string; verdict: GovernanceFlag["verdict"]; flag: GovernanceFlag };
  const [reads, { coverage, binding, review }, stale] = await Promise.all([
    mapLimit(pairs, JUDGE_CONCURRENCY, async ({ sentence, source_id, text, overlap }): Promise<Read> => {
      const where = titleById.get(source_id) ?? source_id;
      const quote = bestPassage(sentence, text, 240).text.trim();
      const base = { kind: "citation_check" as const, claim_text: sentence, source_id };
      // One state, one question (spike: `noul` added nothing next to the choice).
      let result;
      try {
        result = await gateway.judge({ claim: sentence, source_passage: text }, [CITATION_JUDGE_QUESTION], { ...opts, cache: true, feature: "citation" });
      } catch {
        // One failed read marks that sentence, never the whole draft (which is already saved).
        return { sentence, source_id, verdict: "amber", flag: { ...base, verdict: "amber", detail: NOT_CHECKED } };
      }
      add(result.usage);
      const answer = readChoice(result, "citation");
      if (!answer) return { sentence, source_id, verdict: "amber", flag: { ...base, verdict: "amber", detail: "The judge returned no answer for this pair.", calibrated: result.calibrated } };
      const probability = answer.probability;
      const verdict = verdictFor(answer.choice, probability, accept);
      return {
        sentence,
        source_id,
        verdict,
        flag: {
          ...base,
          verdict,
          probability,
          calibrated: result.calibrated,
          detail: `Read as "${answer.choice.replace(/_/g, " ")}" at ${probability.toFixed(2)}${result.calibrated ? "" : " (estimated, not calibrated)"} against ${where}: “${quote.length > 220 ? `${quote.slice(0, 220)}…` : quote}”${overlap < 0.4 ? " The source shares few of this sentence's words." : ""}`,
        },
      };
    }),
    // D-044: coverage and commits-TSI in one request, so the review queue can order by it.
    requirement ? draftCheck(gateway, requirement.text, item.response_text, opts) : Promise.resolve({ coverage: null, binding: null, review: null }),
    staleCheck(db, gateway, [...new Set(pairs.map((p) => p.source_id))].flatMap((id) => (sliceById.has(id) ? [{ source_id: id, text: sliceById.get(id)! }] : [])), opts),
  ]);

  // One verdict per sentence: a source that contradicts it wins over one that supports it, so a
  // sentence two sources disagree on is never counted as supported (adversarial review 2c).
  const flags: GovernanceFlag[] = [];
  const claims: typeof item.claims = [];
  // D-595: a sentence the drafter wrote as application has no source by design; it is read as such, never as unsupported.
  const applied = applicationSentences(sentences, item.claims);
  for (const sentence of sentences.slice(0, MAX_SENTENCES)) {
    const mine = reads.filter((r) => r.sentence === sentence);
    const red = mine.find((r) => r.verdict === "red");
    const green = mine.filter((r) => r.verdict === "green");
    if (applied.has(sentence) && !mine.length) {
      flags.push({ kind: "citation_check", verdict: "amber", claim_text: sentence, detail: APPLICATION_NOTE });
      claims.push({ claim_text: sentence, source_ids: [], support_class: APPLICATION });
      continue;
    }
    if (!mine.length) {
      const detail = sliceById.size
        ? "New text: no source the drafter read shares this sentence's words. Nobody has checked it against a source."
        : staleIds.size
          ? "The library text behind this answer changed or was removed. Nobody checked this sentence."
          : "No source to check it against: this answer was written without the library.";
      flags.push({ kind: "citation_check", verdict: "amber", claim_text: sentence, detail });
      claims.push({ claim_text: sentence, source_ids: [], support_class: "unsupported" });
      continue;
    }
    if (red) flags.push(red.flag);
    else if (green.length) flags.push(green[0].flag);
    else flags.push(mine.find((r) => r.flag.detail === NOT_CHECKED)?.flag ?? mine[0].flag);
    if (!red && green.length) greenClaims.add(sentence);
    claims.push({
      claim_text: sentence,
      source_ids: (green.length ? green : mine).map((r) => r.source_id),
      support_class: red ? "unsupported" : green.length ? "direct_source" : "inference",
    });
  }
  // A source the drafter read whose library text changed since: its sentences can't be read against it.
  for (const s of frozen?.stale ?? []) {
    if (!item.source_content_item_ids.includes(s.content_item_id)) continue;
    flags.push({
      kind: "citation_check",
      verdict: "amber",
      claim_text: s.title,
      source_id: s.content_item_id,
      detail: "The library text changed or was removed after the draft was written. Nobody checked the sentences drawn from it.",
    });
  }
  for (const sentence of sentences.slice(MAX_SENTENCES)) {
    flags.push({ kind: "citation_check", verdict: "amber", claim_text: sentence, detail: `Not checked: only the first ${MAX_SENTENCES} sentences of an answer are read. Check this one by hand.` });
    claims.push({ claim_text: sentence, source_ids: [], support_class: "unsupported" });
  }
  if (coverage) add(coverage.usage);
  if (binding && !coverage) add(binding.usage);
  for (const usage of stale.usages) add(usage);
  // D-034: a source Jev reads as stale gets an amber flag naming it, and lowers freshness below.
  for (const read of stale.stale) {
    const title = titleById.get(read.source_id) ?? read.source_id;
    flags.push({
      kind: "citation_check",
      verdict: "amber",
      claim_text: title,
      source_id: read.source_id,
      probability: read.probability,
      calibrated: read.calibrated,
      detail: `${title} reads as likely out of date (${read.probability.toFixed(2)}${read.calibrated ? "" : ", estimated"}). Check it with its owner before relying on it.`,
    });
  }

  const no_claims = claims.length === 0;
  const source_support = no_claims ? 1 : greenClaims.size / claims.length;
  const requirement_coverage = coverage?.probability ?? null;
  const staleness = Math.max(0, ...stale.stale.map((r) => r.probability));
  const freshness = stale.stale.length > 0 && item.confidence_profile ? Math.min(item.confidence_profile.freshness, 1 - staleness) : null;
  const profile = item.confidence_profile
    ? {
        ...item.confidence_profile,
        ...(no_claims ? {} : { source_support }),
        ...(requirement_coverage === null ? {} : { requirement_coverage }),
        ...(freshness === null ? {} : { freshness }),
      }
    : // An edited or hand-written version has no drafter profile: build one from the reads alone.
      // Promise risk waits for the governance checks, which run right after this one.
      // Without a coverage read there is nothing to build it from, so none is built and
      // the answer isn't sent back to drafting on a read that never came.
      requirement_coverage === null
      ? null
      : {
          source_support,
          requirement_coverage,
          freshness: 1 - staleness,
          promise_risk: 1,
          overall: Math.min(source_support, requirement_coverage, 1 - staleness),
        };
  // Source support and coverage just moved, so the routing moves with it (WO item 4).
  // A human may already have moved this item on; the check never pulls it back.
  const reroutable = item.status === "drafted" || item.status === "needs_domain_review";
  const routing = profile && reroutable ? routingFor(profile, policy, { claims: claims.length }) : null;
  // The subject area Jev picks joins the named reviews, so the area's expert
  // finds the answer in their packet. A review that already names the area isn't repeated.
  const named = routing ? [...item.required_domain_reviews.filter((r) => !PROFILE_REVIEWS.has(r)), ...routing.required_reviews] : item.required_domain_reviews;
  const subject = review && review.probability >= policy.sme.review_subject_accept.value && !named.some((r) => reviewMentionsDomain(r, review.domain)) ? [review.domain] : [];
  const reviews = [...new Set([...named, ...subject])];
  const reviewsMoved = reviews.length !== item.required_domain_reviews.length || reviews.some((r, i) => r !== item.required_domain_reviews[i]);

  db.update(response_items)
    .set({
      // This module owns citation_check flags only; other kinds survive a re-run.
      governance_flags: [...item.governance_flags.filter((f) => f.kind !== "citation_check"), ...flags],
      // The claims are these words' sentences now, so an edited answer never shows the old draft's claims.
      claims,
      confidence_profile: profile,
      // The profile's own review labels are re-derived from the judged numbers; the drafter's domain names stay.
      ...(routing ? { status: routing.status } : {}),
      ...(reviewsMoved ? { required_domain_reviews: reviews } : {}),
    })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();

  return { flags, source_support, requirement_coverage, no_claims, calls, cost_usd, input_tokens, output_tokens };
}
