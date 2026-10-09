/**
 * Client-safe (no db): the Add files dialog's first guess at whether a picked file is read for
 * requirements. Only a default; the person sees each box and changes it.
 *
 * An RFP with requirements already read: unticked, because a later file is usually an addendum, whose
 * new questions are offered when someone checks it. An RFP with none yet: ticked, except a file whose
 * name says it's answers, a change, an exhibit or pricing (Nikki, 9 Oct: FAU's Q&A file).
 */
const NOT_THE_QUESTIONS = /(^|[^a-z])q\s*&\s*a([^a-z]|$)|q\s*and\s*a\b|questions?\s*(and|&)\s*answers?|addend|amend|exhibit|attachment|pricing/i;

export function readForRequirementsByDefault(filename: string, hasRequirements: boolean): boolean {
  if (hasRequirements) return false;
  return !NOT_THE_QUESTIONS.test(filename);
}

/** The form field Add files sends: one value per picked file, in the order the files are sent. */
export const REQUIREMENTS_FIELD = "read_for_requirements";
