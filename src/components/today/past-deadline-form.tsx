"use client";

import { Optional } from "@/components/tsi/form-field";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { choiceClass, FIELD_LABEL, HELP, LEGEND, RADIO, useMoveOn } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { PAST_DEADLINE_CHOICES, type PastDeadlineChoice } from "@/lib/rfp/past-deadline-choices";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";

const HINT: Record<PastDeadlineChoice, string> = {
  sent: "It waits for the outcome. Record won or lost from Debrief.",
  withdrawn: "Closed as withdrawn. Reopen undoes it.",
  no_bid: "Closed as not bid. Reopen undoes it.",
};

const DONE: Record<PastDeadlineChoice, string> = { sent: "Marked as sent", withdrawn: "Closed as withdrawn", no_bid: "Closed as not bid" };

/** confirm_sent (D-088): the deadline passed; one choice settles the RFP and clears its acts. */
export function PastDeadlineForm({
  rfpId,
  actorName,
  head,
  settle,
}: {
  rfpId: string;
  actorName: string;
  nextHref: string;
  head: React.ReactNode;
  settle: (formData: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const [choice, setChoice] = useState<PastDeadlineChoice | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const moveOn = useMoveOn<{ choice: PastDeadlineChoice | ""; note: string }>((d) => {
    setChoice(d.choice);
    setNote(d.note);
  });

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        moveOn.record(() => settle(formData), { what: choice ? DONE[choice] : undefined, data: { choice, note } });
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      <DetailScroll>
        {head}
        <fieldset className="mt-5 grid max-w-md gap-1.5">
          <legend className={LEGEND}>What happened</legend>
          {(Object.keys(PAST_DEADLINE_CHOICES) as PastDeadlineChoice[]).map((c) => (
            <label key={c} className={choiceClass(choice === c)}>
              <input type="radio" name="choice" value={c} checked={choice === c} onChange={() => setChoice(c)} className={RADIO} />
              {PAST_DEADLINE_CHOICES[c]}
            </label>
          ))}
          {choice && <p className={HELP}>{HINT[choice]}</p>}
        </fieldset>
        <div className="mt-4 grid max-w-md gap-1.5">
          <label htmlFor="past_deadline_note" className={FIELD_LABEL}>
            Note <Optional />
          </label>
          <Input id="past_deadline_note" name="note" value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" placeholder="Sent through the portal on the 14th" />
        </div>
        {error && (
          <FormError className="mt-3">
            {error}
          </FormError>
        )}
      </DetailScroll>
      <ActBar actor={actorName}>
        <SubmitButton hintBefore missing={choice ? null : "Pick what happened."}>
          Record
        </SubmitButton>
      </ActBar>
    </form>
  );
}
