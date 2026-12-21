"use client";

import { parseAsString, useQueryStates } from "nuqs";
import { questionsLine, shownDepartment, type QuestionRef } from "@/lib/facts/question-departments";

/**
 * D-513. Library › Facts's head line follows the view below it, so its numbers match what is on screen: the registry's
 * counts, the questions (and the department shown), or the closed questions.
 */
export function FactsMeta({ registry, questions, mine, closed }: { registry: string; questions: QuestionRef[]; mine: string[]; closed: number }) {
  const [p] = useQueryStates({ view: parseAsString, dept: parseAsString });
  if (p.view === "questions" && questions.length) return <>{questionsLine(questions, shownDepartment(questions, mine, p.dept))}</>;
  if (p.view === "closed" && closed) return <>{`${closed.toLocaleString("en-US")} ${closed === 1 ? "question" : "questions"} closed as not a fact we keep`}</>;
  return <>{registry}</>;
}
