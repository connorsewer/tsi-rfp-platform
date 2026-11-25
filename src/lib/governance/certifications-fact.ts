import type { Db } from "@/lib/domain/db";
import { effectiveFacts, factsFor, type FactRow, type FactSubject } from "@/lib/facts/resolve";

/**
 * The one place that says which fact the certification check reads (D-553 step 1). Every check,
 * link, wording rule and approval read takes the certifications fact from here, so the move to one
 * fact per certification changes this file and not seven copies of the same lookup. Which value
 * counts for a subject (an RFP's own, a company's, the registry's) is the resolver's (D-547).
 */

/** The fact's name. The check finds it by this name, so the name stays (D-213, D-539). */
export const CERTIFICATIONS_LABEL = "Certifications";

/** Pure: the certifications fact in force among `rows`, the overlay's when there is one (D-009). */
export function certificationsFact<R extends FactRow>(rows: readonly R[]): R | undefined {
  // effectiveFacts hands back one of the rows given, so the row keeps its own type.
  return effectiveFacts([...rows]).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact as R | undefined;
}

/** The certifications fact that counts for the subject: what the certification check reads. */
export function certificationsFor(db: Db, subject: FactSubject): FactRow | undefined {
  return factsFor(db, subject).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact;
}

/** The text the certification check compares claims against for the subject; undefined lets the check use its own default. */
export const certificationsText = (db: Db, subject: FactSubject): string | undefined => certificationsFor(db, subject)?.value_text;
