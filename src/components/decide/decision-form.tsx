"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { DECISION_SOURCE, PURSUIT_DECISION } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

const FIELD = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";
const LABEL = "text-xs font-semibold text-muted-foreground";

/**
 * The pursue decision. The only path to a `bid_decisions` row. The override
 * reason appears the moment the choice differs from the recommendation, and the
 * recommendation stays on screen either way.
 */
export function DecisionForm({
  rfpId,
  actorId,
  systemRecommendation,
  decisionPackageId,
  submit,
}: {
  rfpId: string;
  actorId: string;
  systemRecommendation: string;
  decisionPackageId: string;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [decision, setDecision] = useState<string>(systemRecommendation);
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const isOverride = decision !== systemRecommendation;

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
      <input type="hidden" name="decision_package_id" value={decisionPackageId} />

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid gap-1">
          <label htmlFor="decision" className={LABEL}>
            Decision
          </label>
          <select id="decision" name="decision" value={decision} onChange={(e) => setDecision(e.target.value)} className={FIELD}>
            {PURSUIT_DECISION.map((d) => (
              <option key={d} value={d}>
                {label(d)}
                {d === systemRecommendation ? " — recommended" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <label htmlFor="decision_source" className={LABEL}>
            Where it came from
          </label>
          <select id="decision_source" name="decision_source" defaultValue="standard_owner_decision" className={FIELD}>
            {DECISION_SOURCE.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <label htmlFor="decision_owner_id" className={LABEL}>
            Decided by
          </label>
          <Input id="decision_owner_id" name="decision_owner_id" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
      </div>

      <div className="grid gap-1">
        <label htmlFor="rationale" className={LABEL}>
          Rationale
        </label>
        <Textarea id="rationale" name="rationale" rows={3} required placeholder="Why this call, in the words you would use in the debrief." />
      </div>

      <div className="grid gap-1">
        <label htmlFor="conditions" className={LABEL}>
          Conditions, one per line
        </label>
        <Textarea id="conditions" name="conditions" rows={2} placeholder="What has to be true for this to hold. Leave empty if nothing." />
      </div>

      {isOverride && (
        <div className="grid gap-1 rounded-lg border border-gov-amber/35 bg-gov-amber-tint p-4">
          <label htmlFor="override_reason" className="text-xs font-semibold text-gov-amber">
            Override reason — required
          </label>
          <p className="mb-1 text-pretty text-sm">
            The package recommends <span className="font-semibold">{label(systemRecommendation).toLowerCase()}</span>. You are
            recording <span className="font-semibold">{label(decision).toLowerCase()}</span>. Both are kept on the record.
          </p>
          <Textarea id="override_reason" name="override_reason" rows={2} required placeholder="What the package missed, or what outweighs it." />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Recording…" : isOverride ? "Record this override" : "Record this decision"}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : "Nothing is sent. The decision, the actor and the rationale are written to the record."}
        </p>
      </div>
    </form>
  );
}
