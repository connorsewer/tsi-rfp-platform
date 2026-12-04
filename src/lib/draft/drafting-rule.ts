import type { CertificationSet } from "@/lib/governance/certification-set";
import { certificationWording } from "@/lib/governance/certifications";
import { STANDARDS, claimPattern } from "@/lib/governance/standards";

/**
 * D-595. What a first draft may assert, in one place: answer in the affirmative and give TSI the best chance to win;
 * hard facts still need a source. The drafting task (AI-TASK-009)
 * reads its rule lines from here, and every check that reads a draft's sentences reads the same three classes.
 *
 * - fact: anything measurable or contractual a buyer could hold TSI to (`HARD_FACTS`). Cited, or a blank.
 * - practice: how TSI does the work. From the library, cited, stated as existing TSI practice.
 * - application: how TSI applies that practice to this buyer's requirement, in the buyer's words. Written freely and
 *   affirmatively, with no citation; it may commit TSI to doing the work asked, never to a hard fact.
 */

/** The claim class the drafter gives an application sentence: no source, by design (`SUPPORT_CLASS`). */
export const APPLICATION = "application" as const;

/** What counts as a hard fact. Widened by the adversarial review: everything a buyer could hold TSI to. */
export const HARD_FACTS = [
  "figures, counts and percentages",
  "prices, rates, fees and commissions",
  "service levels, turnaround times and how often something happens",
  "dates and durations",
  "staffing counts and named people",
  "certifications, licences and insurance",
  "locations and sites, and whether work is done offshore",
  "subcontractors",
  "systems, tools and products by name",
  "named clients and results for them",
  "legal and contract terms",
] as const;

/** D-595: present content as existing TSI practice, then show how TSI will apply it. */
export const ANSWER_SHAPE =
  "Shape every answer the way TSI's best proposals read: a lead-in that answers the requirement directly in the buyer's terms; then TSI's practice, stated as what TSI does today; then how TSI will apply that practice to this buyer's requirement. With several asks, do this for each part in the requirement's order. Keep every detail a cited source gives that answers the requirement, such as a level, a version or a count: a longer answer never drops one.";

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/**
 * The sentences of an answer the drafter marked as application: a claim with support_class application whose words
 * are nearly all in the sentence. Pure. A sentence a person rewrote no longer matches, so it is read as new text.
 */
const MONTHS = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/;
const MONEY = /[%$€£¥]/;
const NUMBER_WORDS = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|dozens?|half|double|twice)\b/i;
const DURATION = /\b(?:hours?|days?|weeks?|months?|years?|minutes?|annually|quarterly|monthly|weekly|daily)\b/i;

/**
 * Code review M1 (D-595): what no sentence may carry under the drafter's "application" label, checked here and never
 * taken on the model's word: a figure (in digits or words), money or a percentage, a date or month, a duration or how often, or a standard.
 */
export function hasHardFact(sentence: string): boolean {
  if (/\d/.test(sentence) || MONEY.test(sentence) || MONTHS.test(sentence) || DURATION.test(sentence) || NUMBER_WORDS.test(sentence)) return true;
  return STANDARDS.some((s) => claimPattern(s).test(sentence));
}

export function applicationSentences(sentences: readonly string[], claims: ReadonlyArray<{ claim_text: string; support_class: string }>): Set<string> {
  const applied = claims.filter((c) => c.support_class === APPLICATION).map((c) => wordsOf(c.claim_text)).filter((w) => w.size);
  const out = new Set<string>();
  for (const sentence of sentences) {
    if (hasHardFact(sentence)) continue;
    const words = wordsOf(sentence);
    if (!words.size) continue;
    // Both ways: a longer sentence that only contains the claim's words is not the claim.
    const same = (claim: Set<string>) => [...claim].filter((w) => words.has(w)).length >= claim.size * 0.8 && [...words].filter((w) => claim.has(w)).length >= words.size * 0.8;
    if (applied.some(same)) out.add(sentence);
  }
  return out;
}

/** The drafting rule's prompt lines for AI-TASK-009, with each standard's wording from Facts. */
export function draftingRuleLines(certifications: CertificationSet): string[] {
  return [
    "Write affirmatively, as the bidder that already does this work and will do it for this buyer. Never hedge with \"may\", \"can\" or \"is able to\" where TSI does the work; never say what TSI does not do unless the requirement asks.",
    ANSWER_SHAPE,
    `Every sentence is one of three kinds, and each claim you return names its kind in support_class. A hard fact is anything a buyer could hold TSI to: ${HARD_FACTS.join("; ")}. State a hard fact only where a retrieved source states it, cited, with support_class direct_source; where no source states it, write a [To confirm: ...] blank in its place, put it in open_questions, and never estimate it. A practice sentence says how TSI does the work today: take it from the retrieved sources, cite it, support_class direct_source. An application sentence says how TSI will apply that practice to this buyer's requirement, in the buyer's own words: write it freely, without a citation, support_class application. An application sentence may commit TSI to doing the work the requirement asks for, but never states a hard fact.`,
    "Where no retrieved source covers a part of the requirement, still answer it: application sentences for how TSI will meet it, a blank for each hard fact it needs, and the part in open_questions. Only a price, a legal or contract term, an insurance or a licence is left as a blank alone; a certification is answered as the certification lines below say.",
    "unsupported_inferences lists only sentences that state a hard fact no source backs. Application sentences are not unsupported inferences.",
    ...certificationWording(certifications),
  ];
}
