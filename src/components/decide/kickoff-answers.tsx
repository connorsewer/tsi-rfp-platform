"use client";

import { useId, useState } from "react";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import { RichBlocks } from "@/components/tsi/rich-text";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { Button } from "@/components/ui/button";

export interface KickoffSuggestionView {
  text: string;
  from: string;
}

/**
 * D-066 (audit D-08). The kick-off questions with a place for their answers. Read mode shows
 * what was recorded, or what the RFP already suggests in muted text; nothing is on the record
 * until a person saves. Edit mode starts each answer from the recorded one, else the suggestion.
 */
export function KickoffAnswers({
  rfpId,
  actorName,
  questions,
  recorded,
  suggestions,
  submit,
}: {
  rfpId: string;
  actorName: string;
  questions: readonly string[];
  recorded: { answers: string[]; line: string } | null;
  suggestions: Array<KickoffSuggestionView | null>;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const start = () => questions.map((_, i) => recorded?.answers[i] || suggestions[i]?.text || "");
  const [editing, setEditing] = useState(false);
  const [answers, setAnswers] = useState<string[]>(start);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => setEditing(false));
  const missing = answers.some((a) => a.trim()) ? null : "Answer at least one question.";

  if (!editing) {
    return (
      <>
        <ol className="flex max-w-[80ch] list-decimal flex-col gap-2 pl-5 text-table marker:text-tertiary">
          {questions.map((q, i) => {
            const answer = recorded?.answers[i]?.trim();
            const hint = !recorded ? suggestions[i] : null;
            return (
              <li key={q} className="text-pretty">
                <span className={answer ? "font-semibold" : undefined}>{q}</span>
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
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setAnswers(start());
              setEditing(true);
            }}
          >
            {recorded ? "Edit the answers" : "Record the answers"}
          </Button>
          <span className="text-meta text-muted-foreground">
            {recorded?.line ?? (suggestions.some((s) => s?.text) ? "Suggestions come from extraction, the requirements, past bids and the plan. Nothing is recorded until you save." : "Captured on the call.")}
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
        answers.forEach((a, i) => fd.set(`answer_${i}`, a));
        run(fd, setError);
      }}
    >
      {questions.map((q, i) => {
        const suggested = !recorded?.answers[i] && suggestions[i]?.text ? suggestions[i] : null;
        return (
          <div key={q} className="flex flex-col gap-1.5">
            <span id={`${ids}-${i}-label`} className={FIELD_LABEL}>
              {i + 1}. {q}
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
          <button type="button" onClick={() => setEditing(false)} className="ml-3 text-link underline-offset-2 hover:underline focus-visible:focus-ring">
            Cancel
          </button>
        }
      />
    </form>
  );
}
