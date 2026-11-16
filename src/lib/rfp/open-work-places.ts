/**
 * D-481 step 4 (S5): where a person does each open-work item, by its check key, so Send, Today and the
 * Overview send a person to the same place for the same item. A path is under `/rfps/<rfp_id>/`; the
 * words are the link's. Final QA's words follow its state, so its caller passes them (`finalQaWords`).
 */
export interface OpenWorkPlace {
  path: string;
  words: string;
}

export const OPEN_WORK_PLACES = {
  questions_approved: { path: "review/approve", words: "Open To approve" },
  answers_checked: { path: "drafting?filter=approved", words: "Open the approved answers" },
  no_guess_blanks: { path: "drafting?filter=all&q=To+confirm", words: "Fill them in on Draft" },
  open_gates: { path: "requirements?filter=gates", words: "Decide them on Requirements" },
  required_artifacts: { path: "exhibits", words: "Open Exhibits" },
  pricing_form: { path: "package", words: "Mark it on Files and checks" },
  signed_forms: { path: "package", words: "Mark it on Files and checks" },
  compliance_matrix: { path: "submission#s-matrix", words: "Open the list" },
  printed_matrix: { path: "drafting/matrix", words: "Open the compliance matrix" },
  draft_checks: { path: "review/final-qa", words: "Confirm them on Final QA" },
  review_checks: { path: "review/final-qa", words: "Confirm them on Final QA" },
  addenda_read: { path: "review/final-qa", words: "Confirm it on Final QA" },
  submit_checks: { path: "submission#s-checks", words: "Confirm it on Checklist" },
  final_qa: { path: "review/final-qa", words: "Go to Final QA" },
} as const satisfies Record<string, OpenWorkPlace>;

export type OpenWorkCheck = keyof typeof OPEN_WORK_PLACES;

/** The place for one item's check under its RFP, or null for a check with no place. */
export function placeOf(rfp_id: string, check: string, words?: string): { href: string; words: string } | null {
  const p = (OPEN_WORK_PLACES as Record<string, OpenWorkPlace>)[check];
  return p ? { href: `/rfps/${rfp_id}/${p.path}`, words: words ?? p.words } : null;
}

/** Final QA's link in the words of its next act (Design, S5): the press while the switch is off, "Mark final QA done" while final QA starts by itself. */
export function finalQaWords(state: "not_ready" | "ready" | "in_qa" | "signed_off", startsItself: boolean): string {
  if (startsItself) return "Mark final QA done";
  return state === "ready" ? "Start final QA" : state === "in_qa" ? "Sign off final QA" : "Go to Final QA";
}
