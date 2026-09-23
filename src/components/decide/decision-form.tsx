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
const RADIO = "size-4 shrink-0 accent-primary outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** The system's suggestion beside a human choice: dashed and neutral, never a governance hue (WO-UI-12). */
function SuggestedMark({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-xs whitespace-nowrap text-muted-foreground">
      {children}
    </span>
  );
}

/**
 * The pursue decision. The only path to a `bid_decisions` row. Nothing is
 * preselected (DESIGN.md "Don't preselect the human choice"): the system's
 * recommendation sits beside its option as a dashed "Suggested" mark, and the
 * override reason appears once the choice differs from it.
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
  const [decision, setDecision] = useState<string>("");
  const [source, setSource] = useState<string>("");
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const isOverride = decision !== "" && decision !== systemRecommendation;
  const missing = !decision ? "Choose a decision to record it." : !source ? "Say where the decision came from to record it." : null;

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing) return;
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await submit(rfpId, formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      <input type="hidden" name="decision_package_id" value={decisionPackageId} />

      <fieldset className="grid gap-2">
        <legend className={`${LABEL} mb-1`}>Decision</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {PURSUIT_DECISION.map((d) => (
            <label key={d} className="flex items-center gap-2 text-[15px]">
              <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => setDecision(d)} className={RADIO} required />
              {label(d)}
              {d === systemRecommendation && <SuggestedMark>Suggested by the package</SuggestedMark>}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <label htmlFor="decision_source" className={LABEL}>
            Where it came from
          </label>
          <select id="decision_source" name="decision_source" value={source} onChange={(e) => setSource(e.target.value)} className={FIELD} required>
            <option value="" disabled>
              Choose one
            </option>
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
        <div className="grid gap-1 rounded-md border border-border-strong bg-surface-subtle p-4">
          <label htmlFor="override_reason" className="text-xs font-semibold text-foreground">
            Override reason (required)
          </label>
          <p className="mb-1 text-pretty text-sm">
            The package suggests <span className="font-semibold">{label(systemRecommendation).toLowerCase()}</span>. You are recording{" "}
            <span className="font-semibold">{label(decision).toLowerCase()}</span>. Both are kept on the record.
          </p>
          <Textarea id="override_reason" name="override_reason" rows={2} required placeholder="What the package missed, or what outweighs it." />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !!missing} aria-busy={pending} aria-describedby="decision_status">
          {pending ? "Recording…" : isOverride ? "Record this override" : "Record pursue decision"}
        </Button>
        <p id="decision_status" role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : (missing ?? "Nothing is sent. The decision, the actor and the rationale are written to the record.")}
        </p>
      </div>
    </form>
  );
}
