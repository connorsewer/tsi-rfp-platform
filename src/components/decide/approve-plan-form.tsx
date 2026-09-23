"use client";

import { useId, useState } from "react";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";

/**
 * decide.md "Approve the plan and start drafting". Not on rule 12, same shape. Approval
 * waives the live kick-off in this build, so the waiver reason is required and written
 * to the record, not assumed.
 */
export function ApprovePlanForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  submit,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit);
  const missing = reason.trim() ? null : "Say why the kick-off is waived.";

  return (
    <form
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("approved_by", actorId);
        run(fd, setError);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-waiver`} className={FIELD_LABEL}>
          Why the live kick-off is waived
        </label>
        <input
          id={`${ids}-waiver`}
          name="kickoff_waiver_reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          autoComplete="off"
          placeholder="Held offline with the team"
          className="h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
        />
        <p className={HELP}>Moves the RFP through kick-off and planning into drafting, in one recorded step.</p>
      </div>
      <ActFooter act="Approve the plan and start drafting" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
