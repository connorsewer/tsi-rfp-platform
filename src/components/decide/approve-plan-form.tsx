"use client";

import { Optional } from "@/components/tsi/form-field";
import { useId, useState } from "react";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";

/**
 * decide.md "Approve the plan and start drafting". Not on rule 12, same shape. D-066: with
 * kick-off answers on the record the kick-off was held and there is nothing to waive; without
 * them the reason is optional, and the record says plainly when none was given.
 */
export function ApprovePlanForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  held = false,
  submit,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  /** Kick-off answers are recorded. */
  held?: boolean;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, undefined, { snapshot: () => reason, restore: setReason });

  return (
    <form
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("approved_by", actorId);
        run(fd, setError);
      }}
    >
      {held ? (
        <p className={HELP}>The kick-off answers are on the record. Approval moves the RFP through kick-off and planning into drafting, in one recorded step.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-waiver`} className={FIELD_LABEL}>
            Why there was no kick-off <Optional />
          </label>
          <input
            id={`${ids}-waiver`}
            name="kickoff_waiver_reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            autoComplete="off"
            placeholder="Held offline with the team"
            className="h-8 w-full rounded-sm border border-input bg-surface px-2 text-table outline-offset-2 placeholder:text-tertiary focus-visible:focus-ring"
          />
          <p className={HELP}>No kick-off answers are recorded, so approval notes the kick-off as skipped. It moves the RFP into drafting in one recorded step.</p>
        </div>
      )}
      <ActFooter act="Approve the plan and start drafting" actorName={actorName} pending={pending} missing={null} error={error} />
    </form>
  );
}
