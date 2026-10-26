"use client";

import { Optional } from "@/components/tsi/form-field";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { ActFooter, choiceClass, FIELD_LABEL, HELP, LEGEND, RADIO, useMoveOn } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { PAST_DEADLINE_CHOICES, PAST_DEADLINE_HINTS, type PastDeadlineChoice } from "@/lib/rfp/past-deadline-choices";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";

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
  const [pending, start] = useTransition();
  const router = useRouter();
  const moveOn = useMoveOn<{ choice: PastDeadlineChoice | ""; note: string }>((d) => {
    setChoice(d.choice);
    setNote(d.note);
  });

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
        start(async () => {
          const r = await settle(formData);
          if (!r.ok) return setError(r.message);
          toast(r.message);
          router.refresh();
        });
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      {inline ? (
        <>
          {fields}
          <ActFooter act="Record" actorName={actorName} pending={pending} missing={choice ? null : "Pick what happened."} error={error} />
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
            <SubmitButton missing={choice ? null : "Pick what happened."}>
              Record
            </SubmitButton>
          </ActBar>
        </>
      )}
    </form>
  );
}
