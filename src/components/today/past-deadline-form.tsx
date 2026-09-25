"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { choiceClass, FIELD_LABEL, HELP, LEGEND, RADIO, markRecorded } from "@/components/tsi/human-act";
import { PAST_DEADLINE_CHOICES, type PastDeadlineChoice } from "@/lib/rfp/past-deadline-choices";
import { ActBar, DetailScroll } from "./act-parts";
import { Optional } from "@/components/tsi/form-field";

const HINT: Record<PastDeadlineChoice, string> = {
  sent: "It waits for the outcome. Record won or lost from Debrief.",
  withdrawn: "Closed as withdrawn. Reopen undoes it.",
  no_bid: "Closed as not bid. Reopen undoes it.",
};

/** confirm_sent (D-088): the deadline passed; one choice settles the RFP and clears its acts. */
export function PastDeadlineForm({
  rfpId,
  actorName,
  nextHref,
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
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        start(async () => {
          const result = await settle(formData);
          if (!result.ok) {
            setError(result.message);
            return;
          }
          toast(result.message);
          markRecorded();
          router.replace(nextHref, { scroll: false });
        });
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
          <Input id="past_deadline_note" name="note" autoComplete="off" placeholder="Sent through the portal on the 14th" />
        </div>
        {error && (
          <p role="alert" className="mt-3 text-table text-gov-contradicts">
            {error}
          </p>
        )}
      </DetailScroll>
      <ActBar actor={actorName}>
        {!choice && <span className="text-meta text-muted-foreground">Pick what happened</span>}
        <Button type="submit" data-primary-act disabled={pending || !choice} aria-busy={pending}>
          {pending ? "Recording…" : "Record"}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </ActBar>
    </form>
  );
}
