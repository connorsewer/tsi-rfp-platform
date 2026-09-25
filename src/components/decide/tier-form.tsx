"use client";

import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { Textarea } from "@/components/ui/textarea";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";

/**
 * decide.md "Assign tier", HumanActForm shape. Tier is a quantity of support, not a
 * verdict: the suggestion is a dashed neutral mark, nothing is preselected, and a
 * different tier asks why.
 */
/** Backlog M19: what the picked tier buys, in one line (the full list is TIER_DELIVERABLES in lib/decide/tier.ts). */
const TIER_SUMMARY: Record<string, string> = {
  white_glove: "A dedicated lead, a live kickoff, and custom strategy, research and design.",
  standard: "An assigned lead, a live kickoff, and standard strategy and templates.",
  automated: "An asynchronous kickoff, lead oversight only, and template design.",
};

export function TierForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  recommendedTier,
  submit,
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  recommendedTier: string;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [tier, setTier] = useState("");
  const [override, setOverride] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => setOverride(""), {
    snapshot: () => ({ tier, override }),
    restore: (d) => {
      setTier(d.tier);
      setOverride(d.override);
    },
  });
  const differs = tier !== "" && tier !== recommendedTier;
  const missing = !tier ? "Choose a tier." : differs && !override.trim() ? "Say why this differs from the suggestion." : null;

  return (
    <form
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("assigned_tier", tier);
        fd.set("assigned_by", actorId);
        run(fd, setError);
      }}
    >
      <fieldset>
        <legend className={LEGEND}>Tier</legend>
        <div className="grid gap-1.5 @lg:grid-cols-3">
          {SUPPORT_TIER.map((t) => (
            <label key={t} className={choiceClass(tier === t)}>
              <input type="radio" name="tier_choice" value={t} checked={tier === t} onChange={() => setTier(t)} className={RADIO} />
              <span className="truncate">{label(t)}</span>
              {t === recommendedTier && (
                <span className="inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-label-xs whitespace-nowrap text-muted-foreground">suggested</span>
              )}
            </label>
          ))}
        </div>
        {TIER_SUMMARY[tier] && <p className="mt-1.5 text-meta text-muted-foreground">{TIER_SUMMARY[tier]}</p>}
      </fieldset>
      {differs && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-override`} className={FIELD_LABEL}>
            Why this differs from the suggestion
          </label>
          <p className={HELP}>
            The suggested tier is {label(recommendedTier).toLowerCase()}. You&rsquo;re assigning {label(tier).toLowerCase()}. Both stay on the record.
          </p>
          <Textarea id={`${ids}-override`} name="override_reason" value={override} onChange={(e) => setOverride(e.target.value)} className="min-h-14" placeholder="What about this pursuit the suggestion didn't weigh" />
        </div>
      )}
      <ActFooter act="Assign tier" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
