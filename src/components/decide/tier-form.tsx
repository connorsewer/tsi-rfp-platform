"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

const FIELD = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";
const LABEL = "text-xs font-semibold text-muted-foreground";

/** Assigns the support tier. A tier other than the recommended one needs a reason. */
export function TierForm({
  rfpId,
  actorId,
  recommendedTier,
  submit,
}: {
  rfpId: string;
  actorId: string;
  recommendedTier: string;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [tier, setTier] = useState<string>(recommendedTier);
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const isOverride = tier !== recommendedTier;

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
          <label htmlFor="assigned_tier" className={LABEL}>
            Tier
          </label>
          <select id="assigned_tier" name="assigned_tier" value={tier} onChange={(e) => setTier(e.target.value)} className={FIELD}>
            {SUPPORT_TIER.map((t) => (
              <option key={t} value={t}>
                {label(t)}
                {t === recommendedTier ? " (recommended)" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <label htmlFor="assigned_by" className={LABEL}>
            Assigned by
          </label>
          <Input id="assigned_by" name="assigned_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
      </div>

      {isOverride && (
        <div className="grid gap-1 rounded-lg border border-gov-amber/35 bg-gov-amber-tint p-4">
          <label htmlFor="override_reason" className="text-xs font-semibold text-gov-amber">
            Override reason (required)
          </label>
          <p className="mb-1 text-pretty text-sm">
            Recommended tier is <span className="font-semibold">{label(recommendedTier).toLowerCase()}</span>. You are assigning{" "}
            <span className="font-semibold">{label(tier).toLowerCase()}</span>.
          </p>
          <Textarea id="override_reason" name="override_reason" rows={2} required placeholder="What about this pursuit the recommendation did not weigh." />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Assigning…" : isOverride ? "Assign this tier as an override" : "Assign this tier"}
        </Button>
        <p role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : "The tier decides what the plan has to cover."}
        </p>
      </div>
    </form>
  );
}
