"use client";

import { useId, useState } from "react";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import { RichBlocks } from "@/components/tsi/rich-text";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { Button } from "@/components/ui/button";
import { KickoffQuestionsEditor, type QuestionsActResult } from "./kickoff-questions-editor";
import { useCanWrite } from "@/components/shell/who-can";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

export interface KickoffSuggestionView {
  text: string;
  from: string;
}

export interface KickoffQuestionView {
  id: string;
  text: string;
}

/**
 * D-066 (audit D-08). The kick-off questions with a place for their answers. Read mode shows
 * what was recorded, or what the RFP already suggests in muted text; nothing is on the record
 * until a person saves. Edit mode starts each answer from the recorded one, else the suggestion.
 *
 * D-113. Answers go by question id. A super admin also gets Change the questions, which edits
 * the list every plan asks in place; answers recorded before keep their own question, and ones
 * whose question left the list show under it in the words they were asked.
 */
export function KickoffAnswers({
  rfpId,
  actorName,
  questions,
  recorded,
  suggestions,
  submit,
  editQuestions,
}: {
  rfpId: string;
  actorName: string;
  questions: readonly KickoffQuestionView[];
  recorded: { answers: string[]; retired: { id: string; question: string; answer: string }[]; line: string } | null;
  suggestions: Array<KickoffSuggestionView | null>;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
  /** Only for a super admin: saves the list every plan asks. */
  editQuestions: { save: (questions: { id: string | null; text: string }[]) => Promise<QuestionsActResult> } | null;
}) {
  const start = () => questions.map((_, i) => recorded?.answers[i] || suggestions[i]?.text || "");
  // Design C1: a viewer reads the answers; recording them is a writer's.
  const canWrite = useCanWrite();
  const [mode, setMode] = useState<"read" | "answers" | "questions">("read");
  const [answers, setAnswers] = useState<string[]>(start);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => setMode("read"));
  const missing = answers.some((a) => a.trim()) ? null : "Answer at least one question.";

  if (mode === "questions" && editQuestions) {
    return <KickoffQuestionsEditor questions={questions} save={editQuestions.save} close={() => setMode("read")} />;
  }

  if (mode === "read") {
    const retired = recorded?.retired ?? [];
    return (
      <>
        <ol className="flex max-w-[80ch] list-decimal flex-col gap-2 pl-5 text-table marker:text-tertiary">
          {questions.map((q, i) => {
            const answer = recorded?.answers[i]?.trim();
            const hint = !recorded ? suggestions[i] : null;
            return (
              <li key={q.id} className="text-pretty">
                <span className={answer ? "font-semibold" : undefined}>{q.text}</span>
                {answer ? (
                  <div className="mt-0.5 text-foreground">
                    <RichBlocks text={answer} blockClassName="mb-1 last:mb-0" />
                  </div>
                ) : hint && !hint.text ? (
                  // AI plan 6.2: nothing to draft from, said plainly instead of a suggestion.
                  <p className="mt-0.5 text-meta text-tertiary">{hint.from}.</p>
                ) : hint?.text.includes("\n") ? (
                  <div className="mt-0.5 text-muted-foreground">
                    <span className="text-tertiary">Suggested</span> <span className="text-meta text-tertiary">{hint.from}</span>
                    <RichBlocks text={hint.text} blockClassName="mb-1 last:mb-0" />
                  </div>
                ) : hint ? (
                  <p className="mt-0.5 text-muted-foreground">
                    <span className="text-tertiary">Suggested:</span> {hint.text} <span className="text-meta text-tertiary">{hint.from}</span>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
        {retired.length > 0 && (
          <section aria-labelledby={`${ids}-retired`} className="flex max-w-[80ch] flex-col gap-2">
            <h3 id={`${ids}-retired`} className="text-meta text-muted-foreground">
              Answered before these questions came off the list
            </h3>
            <ul className="flex flex-col gap-2 text-table">
              {retired.map((r) => (
                <li key={r.id} className="text-pretty">
                  <span className="text-muted-foreground">{r.question}</span>
                  <div className="mt-0.5">
                    <RichBlocks text={r.answer} blockClassName="mb-1 last:mb-0" />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {canWrite && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setAnswers(start());
                setMode("answers");
              }}
            >
              {recorded ? "Edit the answers" : "Record the answers"}
            </Button>
          )}
          {editQuestions && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setMode("questions")}>
              Change the questions
            </Button>
          )}
          <span className="text-meta text-muted-foreground">
            {recorded?.line ?? (!canWrite ? "Only writers record the answers." : suggestions.some((s) => s?.text) ? "Suggestions come from extraction, the requirements, past bids and the plan. Nothing is recorded until you save." : "Captured on the call.")}
          </span>
        </div>
      </>
    );
  }

  return (
    <form
      className="flex max-w-[80ch] flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        questions.forEach((q, i) => fd.set(`answer:${q.id}`, answers[i] ?? ""));
        fd.set("asked", JSON.stringify(questions.map((q) => ({ id: q.id, text: q.text }))));
        run(fd, setError);
      }}
    >
      {questions.map((q, i) => {
        const suggested = !recorded?.answers[i] && suggestions[i]?.text ? suggestions[i] : null;
        return (
          <div key={q.id} className="flex flex-col gap-1.5">
            <span id={`${ids}-${i}-label`} className={FIELD_LABEL}>
              {i + 1}. {q.text}
            </span>
            <RichTextEditor
              ariaLabelledBy={`${ids}-${i}-label`}
              ariaDescribedBy={suggested ? `${ids}-${i}-help` : undefined}
              autoFocus={i === 0}
              value={answers[i]}
              onChange={(md) => setAnswers((prev) => prev.map((a, j) => (j === i ? md : a)))}
              className="text-table @xl:text-table"
              contentClassName="min-h-10"
            />
            {suggested && (
              <p id={`${ids}-${i}-help`} className={HELP}>
                Suggested. {suggested.from}. Edit it or clear it.
              </p>
            )}
          </div>
        );
      })}
      <ActFooter
        act="Save the kick-off answers"
        actorName={actorName}
        pending={pending}
        missing={missing}
        error={error}
        note={
          <button type="button" onClick={() => setMode("read")} className={cn(LINK_ALONE, "ml-3")}>
            Cancel
          </button>
        }
      />
    </form>
  );
}
