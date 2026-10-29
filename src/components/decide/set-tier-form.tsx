"use client";

import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { Textarea } from "@/components/ui/textarea";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import { TIER_SUMMARY } from "@/lib/decide/form-words";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";
import { SuggestedTag } from "@/components/tsi/suggested-tag";

/**
 * D-220. The tier on its own, once the tier and plan are past confirming. As on the confirm form, the
 * suggestion is a dashed mark and nothing is preselected, and a tier other than the suggestion asks why (rule 12).
 * An RFP still planning with no tier moves to drafting when its tier is recorded.
 */
export function SetTierForm({
  rfpId,
  actorName,
  recommendedTier,
  currentTier,
  toDrafting,
  submit,
}: {
  rfpId: string;
  actorName: string;
  /** The suggestion, when one is on file. Without one there is nothing to differ from. */
  recommendedTier: string | null;
  /** The tier on record, if any. */
  currentTier: string | null;
  toDrafting: boolean;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
}) {
  const [tier, setTier] = useState("");
  const [override, setOverride] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    setTier("");
    setOverride("");
  });
  const differs = tier !== "" && !!recommendedTier && tier !== recommendedTier;
  const missing = !tier
    ? "Choose a tier."
    : tier === currentTier
      ? "That's the tier on record."
      : differs && !override.trim()
        ? "Say why this differs from the suggestion."
        : null;

  return (
    <form
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("tier", tier);
        if (differs) fd.set("override_reason", override.trim());
        run(fd, setError);
      }}
    >
      <fieldset>
        <legend className={LEGEND}>Support tier</legend>
        <div className="grid gap-1.5 @lg:grid-cols-3">
          {SUPPORT_TIER.map((t) => (
            <label key={t} className={choiceClass(tier === t)}>
              <input type="radio" name={`${ids}-tier`} value={t} checked={tier === t} onChange={() => setTier(t)} className={RADIO} />
              <span className="truncate">{label(t)}</span>
              {t === recommendedTier && <SuggestedTag />}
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
            The suggested tier is {label(recommendedTier).toLowerCase()}. You&rsquo;re choosing {label(tier).toLowerCase()}. Both stay on the record.
          </p>
          <Textarea id={`${ids}-override`} value={override} onChange={(e) => setOverride(e.target.value)} className="min-h-14" placeholder="What about this pursuit the suggestion did not weigh" />
        </div>
      )}

      <p className={HELP}>
        {toDrafting ? "Recording it moves the RFP into drafting and opens the branded proposal." : "The plan stays as it is. Earlier tiers stay on the record."}
      </p>

      <ActFooter act={currentTier ? "Change tier" : "Record tier"} actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
