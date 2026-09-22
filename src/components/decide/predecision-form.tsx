"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PendingApprovalChip } from "@/components/rfp/chips";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

const LABEL = "text-xs font-semibold text-muted-foreground";

/**
 * Authorizes work before the decision (BR-006). The cap defaults from policy and
 * carries the pending-approval mark, because no number here is approved yet.
 */
export function PreDecisionForm({
  rfpId,
  actorId,
  defaultCapHours,
  capApprover,
  permitted,
  prohibited,
  submit,
}: {
  rfpId: string;
  actorId: string;
  defaultCapHours: number;
  capApprover: string;
  permitted: readonly string[];
  prohibited: readonly string[];
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <div className="grid gap-1">
          <label htmlFor="effort_cap_hours" className={LABEL}>
            Effort cap, hours
          </label>
          <Input id="effort_cap_hours" name="effort_cap_hours" type="number" min={1} step={1} defaultValue={defaultCapHours} className="h-9 tabular-nums" />
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <PendingApprovalChip /> {capApprover}
          </p>
        </div>
        <div className="grid gap-1">
          <label htmlFor="authorized_by" className={LABEL}>
            Authorized by
          </label>
          <Input id="authorized_by" name="authorized_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
          <p className="text-xs text-muted-foreground">Escalates to the opportunity owner unless you name someone else.</p>
        </div>
      </div>

      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className={LABEL}>Permitted before the decision</dt>
          <dd className="mt-1 text-pretty">{permitted.map((t) => t.replace(/_/g, " ")).join(", ")}</dd>
        </div>
        <div>
          <dt className={LABEL}>Never before the decision</dt>
          <dd className="mt-1 text-pretty">{prohibited.map((t) => t.replace(/_/g, " ")).join(", ")}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
          {pending ? "Authorizing…" : "Authorize work before the decision"}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : "The RFP will read work started, decision pending — never as if the decision were made."}
        </p>
      </div>
    </form>
  );
}
