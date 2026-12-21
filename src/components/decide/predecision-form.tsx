"use client";

import { useId, useState } from "react";
import { labelInSentence } from "@/lib/rfp/state-words";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Textarea } from "@/components/ui/textarea";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import { Optional } from "@/components/tsi/form-field";

const words = (list: readonly string[]) => list.map((t) => labelInSentence(t)).join(", ");

/**
 * decide.md "Authorize work before the decision" (BR-006), HumanActForm shape. The cap
 * starts from policy and carries the pending-approval mark, because no number here is
 * approved yet. A rationale is required.
 */
export function PreDecisionForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  defaultCapHours,
  capApprover,
  permitted,
  prohibited,
  submit,
  primary = true,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  defaultCapHours: number;
  /** Null once the cap is approved (D-090). */
  capApprover: string | null;
  permitted: readonly string[];
  prohibited: readonly string[];
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
  /** Rule 11: false when the pursue decision form on the same rail is the one ⌘↵ presses. */
  primary?: boolean;
}) {
  const [hours, setHours] = useState(String(defaultCapHours));
  const [rationale, setRationale] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => setRationale(""));
  const cap = Number(hours);
  const missing = !(cap > 0) ? "Enter a cap above zero hours." : null;

  return (
    <form
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("authorized_by", actorId);
        run(fd, setError);
      }}
    >
      <p className={HELP}>The RFP will read work started, decision pending. It never reads as decided.</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-cap`} className={FIELD_LABEL}>
          Hours allowed before the decision
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <input
            id={`${ids}-cap`}
            name="effort_cap_hours"
            type="number"
            min={1}
            step={1}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            className="h-(--control-h) w-24 rounded-sm border border-input bg-surface px-2 text-table tabular-nums focus-visible:focus-ring"
          />
          {capApprover && <PendingApproval approver={capApprover} href="/policy#decision.pre_decision_effort_cap_hours" />}
        </div>
      </div>
      <dl className="grid gap-x-6 gap-y-1 text-table @md:grid-cols-[max-content_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Permitted</dt>
        <dd className="text-pretty">{words(permitted)}</dd>
        <dt className="text-muted-foreground">Never before the decision</dt>
        <dd className="text-pretty">{words(prohibited)}</dd>
      </dl>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-why`} className={FIELD_LABEL}>
          Rationale <Optional />
        </label>
        <Textarea id={`${ids}-why`} name="rationale" value={rationale} onChange={(e) => setRationale(e.target.value)} className="min-h-14" placeholder="Why the work cannot wait for the decision" />
      </div>
      <ActFooter act="Authorize pre-decision work" primary={primary} actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
