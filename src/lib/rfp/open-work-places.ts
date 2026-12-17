import { locate, type StageKey } from "./stages";
import { shownHref } from "@/lib/shell/team-features";

/**
 * D-481 step 4 (S5): where a person does each open-work item, by its check key, so Send, Today and the
 * Overview send a person to the same place for the same item. A path is under `/rfps/<rfp_id>/`.
 *
 * D-481 step 3 (Design, 18 Nov): the link words are "Go to <the view's label>" in both lenses (Design kept
 * "Go to Requirements" in Lite too: it names the page the press lands on), read from
 * the stage table through `locate()`, so a renamed view cannot drift. Only the presses below say more,
 * and the test checks each one lands where its words say. Final QA's words follow its state, so its
 * caller passes them (`finalQaWords`).
 */
export interface OpenWorkPlace {
  path: string;
  /** A press that says more than "Go to <view>". */
  words?: string;
}

export const OPEN_WORK_PLACES = {
  questions_approved: { path: "review/approve", words: "Go to Draft" },
  answers_checked: { path: "drafting?filter=approved" },
  no_guess_blanks: { path: "drafting?filter=all&q=To+confirm", words: "Fill it" },
  open_gates: { path: "requirements?filter=gates" },
  required_artifacts: { path: "exhibits" },
  pricing_form: { path: "package", words: "Mark it on Files and checks" },
  signed_forms: { path: "package", words: "Mark it on Files and checks" },
  compliance_matrix: { path: "submission#s-matrix", words: "Open the list" },
  printed_matrix: { path: "drafting/matrix", words: "Open the matrix" },
  draft_checks: { path: "review/final-qa" },
  review_checks: { path: "review/final-qa" },
  addenda_read: { path: "review/final-qa" },
  submit_checks: { path: "submission#s-checks" },
  final_qa: { path: "review/final-qa" },
} as const satisfies Record<string, OpenWorkPlace>;

/** D-636: with the switch off, a check whose page is hidden but whose work the bid still does is placed where it is done. */
const TEAM_OFF_PLACES: Readonly<Record<string, OpenWorkPlace>> = { addenda_read: { path: "package" } };
const placeFor = (check: string, team: boolean): OpenWorkPlace | undefined => (team ? undefined : TEAM_OFF_PLACES[check]) ?? (OPEN_WORK_PLACES as Record<string, OpenWorkPlace>)[check];

/** D-481 step 3: questions nobody writes yet are assigned on Plan, not approved on Draft. */
export const ASSIGN_WRITERS_PLACE: OpenWorkPlace = { path: "plan#who-h" };

/** The view a place path opens, as the stage table names it. */
export function viewOf(path: string) {
  const [route, query = ""] = path.split("#")[0].split("?");
  return locate(route.split("/"), query, true).sub;
}

/** The words of a place: its own press, else "Go to <view>". */
export function placeWords(place: OpenWorkPlace): string {
  if ("words" in place && place.words) return place.words;
  const view = viewOf(place.path);
  return view ? `Go to ${view.label}` : "Open it";
}

const hrefOf = (rfp_id: string, place: OpenWorkPlace, words?: string) => ({ href: `/rfps/${rfp_id}/${place.path}`, words: words ?? placeWords(place) });

/** The place for one item's check under its RFP, or null for a check with no place. */
export function placeOf(rfp_id: string, check: string, team: boolean, words?: string): { href: string; words: string } | null {
  const p = placeFor(check, team);
  return p ? hrefOf(rfp_id, p, words) : null;
}

/** Where questions with no writer get one. */
export const assignWritersPlace = (rfp_id: string) => hrefOf(rfp_id, ASSIGN_WRITERS_PLACE);

/** Final QA's link in the words of its next act (Design, S5): the press while the switch is off, "Mark final QA done" while final QA starts by itself. */
export function finalQaWords(state: "not_ready" | "ready" | "in_qa" | "signed_off", startsItself: boolean): string {
  if (state === "not_ready" || state === "signed_off") return "Go to Final QA";
  if (startsItself) return "Mark final QA done";
  return state === "ready" ? "Start final QA" : state === "in_qa" ? "Sign off final QA" : "Go to Final QA";
}

/**
 * D-481 step 3: the stage shown (`team`) a check's work is on, from its own place, so a line that cannot start yet still
 * counts where it will be done. Lite's tabs carry no open-work count (Design on #1120: Start's count only).
 */
export function whereDone(check: string, person: string | null | undefined, team: boolean): StageKey | null {
  const place = check === "questions_approved" && person === null ? ASSIGN_WRITERS_PLACE : placeFor(check, team);
  if (!place) return null;
  const [route, query = ""] = place.path.split("#")[0].split("?");
  const rest = route.split("/");
  return locate(rest, query, team).stage?.key ?? null;
}

/** D-636: a check done on a hidden page is no open work with the switch off, on any list, chip or Checklist count. */
export const placeShown = (check: string, team: boolean): boolean => {
  const place = placeFor(check, team);
  return !place || shownHref(`/rfps/_/${place.path}`, team) !== null;
};
