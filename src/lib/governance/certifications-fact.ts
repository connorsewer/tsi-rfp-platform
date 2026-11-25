import type { Db } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { effectiveFacts, type FactRow } from "./numbers";

/**
 * The one place that says which fact the certification check reads (D-553 step 1). Every check,
 * link, wording rule and approval read takes the certifications fact from here, so the move to one
 * fact per certification changes this file and not seven copies of the same lookup.
 */

/** The fact's name. The check finds it by this name, so the name stays (D-213, D-539). */
export const CERTIFICATIONS_LABEL = "Certifications";

/** Pure: the certifications fact in force among `rows`, the overlay's when there is one (D-009). */
export function certificationsFact<R extends FactRow>(rows: readonly R[]): R | undefined {
  return effectiveFacts([...rows]).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact as R | undefined;
}

/** The certifications fact in force, read from the registry. */
export function readCertificationsFact(db: Db): FactRow | undefined {
  return certificationsFact(db.select().from(facts_registry).all());
}

/** The text the certification check compares claims against; undefined lets the check use its own default. */
export function certificationsRow(db: Db): string | undefined {
  return readCertificationsFact(db)?.value_text;
}
