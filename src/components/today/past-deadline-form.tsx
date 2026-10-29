"use client";

import { Optional } from "@/components/tsi/form-field";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { ActFooter, choiceClass, FIELD_LABEL, HELP, LEGEND, RADIO, useMoveOn } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { PAST_DEADLINE_CHOICES, PAST_DEADLINE_HINTS, type PastDeadlineChoice } from "@/lib/rfp/past-deadline-choices";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";
import { useHeld, useRestore, useUndo } from "@/components/shell/undo";

const DONE: Record<PastDeadlineChoice, string> = { sent: "Marked as sent", withdrawn: "Closed as withdrawn", no_bid: "Closed as not bid" };

/**
 * confirm_sent (D-088): the deadline passed; one choice settles the RFP and clears its acts. Today holds it in its
 * detail pane; Submit › Checklist holds the same form inline (`inline`, cohesion pick D1), where it records on the spot.
 */
export function PastDeadlineForm({
  rfpId,
  actorName,
  head,
  settle,
  inline = false,
}: {
  rfpId: string;
  actorName: string;
  nextHref?: string;
  head?: React.ReactNode;
  settle: (formData: FormData) => Promise<{ ok: boolean; message: string }>;
  inline?: boolean;
}) {
  const [choice, setChoice] = useState<PastDeadlineChoice | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const restore = (d: { choice: PastDeadlineChoice | ""; note: string }) => {
    setChoice(d.choice);
    setNote(d.note);
  };
  const moveOn = useMoveOn(restore);
  // Off Today the record waits behind the same Undo toast (rule 7); Undo puts the choice back.
  const { hold } = useUndo();
  const key = `past-deadline:${rfpId}`;
  useRestore(inline ? key : null, restore);
  const held = useHeld(key);

  const fields = (
    <>
      <fieldset className={inline ? "grid max-w-md gap-1.5" : "mt-5 grid max-w-md gap-1.5"}>
          <legend className={LEGEND}>What happened</legend>
          {(Object.keys(PAST_DEADLINE_CHOICES) as PastDeadlineChoice[]).map((c) => (
            <label key={c} className={choiceClass(choice === c)}>
              <input type="radio" name="choice" value={c} checked={choice === c} onChange={() => setChoice(c)} className={RADIO} />
              {PAST_DEADLINE_CHOICES[c]}
            </label>
          ))}
          {choice && <p className={HELP}>{PAST_DEADLINE_HINTS[choice]}</p>}
        </fieldset>
        <div className={inline ? "grid max-w-md gap-1.5" : "mt-4 grid max-w-md gap-1.5"}>
          <label htmlFor="past_deadline_note" className={FIELD_LABEL}>
            Note <Optional />
          </label>
          <Input id="past_deadline_note" name="note" value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" placeholder="Sent through the portal on the 14th" />
        </div>
    </>
  );

  return (
    <form
      data-act-form
      className={inline ? "flex flex-col gap-4" : "flex min-h-0 flex-1 flex-col"}
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        if (moveOn.record(() => settle(formData), { what: choice ? DONE[choice] : undefined, data: { choice, note } })) return;
        // Off Today there is no next item to move on to: record here, and the page shows what changed.
        hold({
          key,
          message: choice ? DONE[choice] : "Recorded",
          back: window.location.pathname,
          data: { choice, note },
          commit: () => settle(formData),
          onCommitted: () => router.refresh(),
        });
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      {inline && held ? (
        <p className={HELP}>{choice ? DONE[choice] : "Recorded"}. Undo stays on the message for a few seconds.</p>
      ) : inline ? (
        <>
          {fields}
          <ActFooter act="Record what happened" actorName={actorName} pending={false} missing={choice ? null : "Choose what happened."} error={error} />
        </>
      ) : (
        <>
          <DetailScroll>
            {head}
            {fields}
            {error && (
              <FormError className="mt-3">
                {error}
              </FormError>
            )}
          </DetailScroll>
          <ActBar actor={actorName}>
            <SubmitButton missing={choice ? null : "Choose what happened."}>
              Record what happened
            </SubmitButton>
          </ActBar>
        </>
      )}
    </form>
  );
}
