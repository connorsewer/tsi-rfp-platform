import { policy } from "@/config/policy";
import type { GovernanceFlag } from "@/lib/domain/schema";

/**
 * D-051. Which stored facts-check flags a person has to look at. Pure, so the Library's client
 * code (cleanup facets) can filter stored flags without pulling in the checker.
 */

/** Bumped when the rules below change, so a rerun re-filters without asking Jev again. */
/** Rule 4 (D-551): a figure states only a fact its words name, and a red links only when shown (facts-refilter.ts). */
/** Rule 5 (D-596): "aligned" beside any standard TSI does not hold raises no certification flag. */
export const FACTS_CHECK_RULES = 5;
/** The number a flag is about: the detail opens with it in quotes. */
const mentionOf = (f: GovernanceFlag) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";
/** "2020", "2023, TSI": a year is when something happened, never a count. */
const isYear = (m: string) => /^(?:19|20)\d{2}\b(?![,.]\d)/.test(m);
/**
 * "5,623 US", "7,679 FT", "2,277 global collectors": a part of the workforce, not the company's
 * headcount (10,000+ worldwide). Rule 3: these reds were the bulk of the headcount flags.
 */
const SCOPE = /\b(?:US|U\.S\.|domestic(?:ally)?|international(?:ly)?|offshore|onshore|nearshore|Canada|Canadian|India|Philippines|FT|PT|full[\s-]?time|part[\s-]?time|collectors?|agents?|representatives?|reps|seats?|locations?|offices?|sites?|centers?|centres?|attorneys?|managers?|supervisors?)\b/i;
/** The words right around the number in the sentence the flag quotes, so a scope elsewhere in it doesn't count. */
function besideMention(f: GovernanceFlag): string {
  const mention = mentionOf(f);
  const at = f.claim_text.indexOf(mention);
  return at < 0 ? mention : f.claim_text.slice(Math.max(0, at - 15), at + mention.length + 30);
}
const isScopedHeadcount = (f: GovernanceFlag) => /for Company headcount:/.test(f.detail) && SCOPE.test(besideMention(f));

/**
 * The flags a person has to look at. A figure the registry disagrees with counts only when Jev
 * was sure which fact it states and it isn't a year: a trial over the library found most
 * low-confidence reds were years or one office's headcount read as the company's, and a count
 * that names its part of the workforce is not a claim about the whole company.
 */
export function keptFlags(flags: GovernanceFlag[]): GovernanceFlag[] {
  return flags.filter(
    (f) =>
      (f.verdict === "red" && !isYear(mentionOf(f)) && !isScopedHeadcount(f) && (f.probability === undefined || f.probability >= policy.library.facts_red_min.value)) ||
      f.verdict === "blocked" ||
      (f.kind === "d3_certification" && f.verdict === "amber"),
  );
}
