"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/**
 * Approving the plan is the gate into drafting. Kickoff is waived for the demo
 * and the waiver is written with its reason, not assumed.
 */
export function ApprovePlanForm({
  rfpId,
  actorId,
  submit,
}: {
  rfpId: string;
  actorId: string;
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
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <label htmlFor="approved_by" className="text-xs font-semibold text-muted-foreground">
            Approved by
          </label>
          <Input id="approved_by" name="approved_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
        <div className="grid gap-1">
          <label htmlFor="kickoff_waiver_reason" className="text-xs font-semibold text-muted-foreground">
            Why the live kickoff is waived
          </label>
          <Input id="kickoff_waiver_reason" name="kickoff_waiver_reason" className="h-9" autoComplete="off" placeholder="Held offline for the demo" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Approving…" : "Approve the plan and start drafting"}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : "Moves the RFP through kickoff pending and planning into drafting, in one recorded step."}
        </p>
      </div>
    </form>
  );
}
