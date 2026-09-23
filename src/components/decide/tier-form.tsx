"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { label } from "@/components/rfp/labels";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

const LABEL = "text-xs font-semibold text-muted-foreground";
const RADIO = "size-4 shrink-0 accent-primary outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** Tier is a quantity of support, not a verdict: the suggestion is a dashed neutral mark (WO-UI-12). */
function SuggestedMark({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-xs border border-dashed border-border-strong bg-surface px-1.5 text-xs whitespace-nowrap text-muted-foreground">
      {children}
    </span>
  );
}

/**
 * Assigns the support tier. Nothing is preselected; the recommended tier is
 * marked beside its option, and choosing another one asks for a reason.
 */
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
  const [tier, setTier] = useState<string>("");
  const [result, setResult] = useState<DecideActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const isOverride = tier !== "" && tier !== recommendedTier;
  const missing = tier ? null : "Choose a tier to assign it.";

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
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset className="grid gap-1.5">
          <legend className={`${LABEL} mb-1`}>Tier</legend>
          {SUPPORT_TIER.map((t) => (
            <label key={t} className="flex items-center gap-2 text-[15px]">
              <input type="radio" name="assigned_tier" value={t} checked={tier === t} onChange={() => setTier(t)} className={RADIO} required />
              {label(t)}
              {t === recommendedTier && <SuggestedMark>Suggested</SuggestedMark>}
            </label>
          ))}
        </fieldset>
        <div className="grid content-start gap-1">
          <label htmlFor="assigned_by" className={LABEL}>
            Assigned by
          </label>
          <Input id="assigned_by" name="assigned_by" defaultValue={actorId} className="h-9" autoComplete="off" required />
        </div>
      </div>

      {isOverride && (
        <div className="grid gap-1 rounded-md border border-border-strong bg-surface-subtle p-4">
          <label htmlFor="override_reason" className="text-xs font-semibold text-foreground">
            Override reason (required)
          </label>
          <p className="mb-1 text-pretty text-sm">
            The suggested tier is <span className="font-semibold">{label(recommendedTier).toLowerCase()}</span>. You are assigning{" "}
            <span className="font-semibold">{label(tier).toLowerCase()}</span>.
          </p>
          <Textarea id="override_reason" name="override_reason" rows={2} required placeholder="What about this pursuit the recommendation did not weigh." />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || !!missing} aria-busy={pending} aria-describedby="tier_status">
          {pending ? "Assigning…" : isOverride ? "Assign this tier as an override" : "Assign this tier"}
        </Button>
        <p id="tier_status" role={result && !result.ok ? "alert" : "status"} className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
          {result ? result.message : (missing ?? "The tier decides what the plan has to cover.")}
        </p>
      </div>
    </form>
  );
}
