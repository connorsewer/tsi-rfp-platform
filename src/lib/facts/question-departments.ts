/**
 * D-513. Which department the questions list shows, read the same way by the list and by the page head's count line,
 * so the two always agree. Pure: the client imports it.
 *
 * `param` is the URL's `dept`: absent opens on the first of the person's own departments that has a question; "all"
 * is every department; an id is that department, unless its last question was just answered.
 */
export const EVERY_DEPARTMENT = "all";

export interface QuestionRef {
  question: { department_id: string | null; department: string | null } | null;
}

/** Each department with a question, with its name, in the order the questions come. */
export function questionDepartments(questions: readonly QuestionRef[]): Array<[string, string]> {
  return [...new Map(questions.filter((q) => q.question?.department_id).map((q) => [q.question!.department_id!, q.question!.department ?? "No department"] as [string, string])).entries()];
}

/** The department shown, or null for every department. */
export function shownDepartment(questions: readonly QuestionRef[], mine: readonly string[], param: string | null): string | null {
  const depts = questionDepartments(questions);
  const has = (id: string) => depts.some(([d]) => d === id);
  if (param === EVERY_DEPARTMENT) return null;
  if (param) return has(param) ? param : null;
  return mine.find(has) ?? null;
}

/** The page head's line for the questions view: "142 questions from sent bids · 61 in Compliance and legal". */
export function questionsLine(questions: readonly QuestionRef[], dept: string | null): string {
  const n = questions.length;
  const all = `${n.toLocaleString("en-US")} ${n === 1 ? "question" : "questions"} from sent bids`;
  if (!dept) return all;
  const name = questionDepartments(questions).find(([d]) => d === dept)?.[1] ?? "this department";
  const here = questions.filter((q) => q.question?.department_id === dept).length;
  return `${all} · ${here.toLocaleString("en-US")} in ${name}`;
}
