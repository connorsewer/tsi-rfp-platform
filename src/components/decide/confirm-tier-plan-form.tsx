"use client";

import { useId, useState } from "react";
import { Optional } from "@/components/tsi/form-field";
import { label } from "@/components/rfp/labels";
import { Textarea } from "@/components/ui/textarea";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, useActSubmit } from "@/components/tsi/human-act";

/** Backlog M19: what the picked tier buys, in one line (the full list is TIER_DELIVERABLES in lib/decide/tier.ts). */
const TIER_SUMMARY: Record<string, string> = {
  white_glove: "A dedicated lead, a live kickoff, and custom strategy, research and design.",
  standard: "An assigned lead, a live kickoff, and standard strategy and templates.",
  automated: "An asynchronous kickoff, lead oversight only, and template design.",
};

const SUGGESTED = "inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-label-xs whitespace-nowrap text-muted-foreground";

/**
 * AI plan 3.5: "Confirm tier and plan", one act where there were two (decide.md "Assign tier"
 * and "Approve the plan"). The tier is a quantity of support, not a verdict: the suggestion is
 * a dashed mark and nothing is preselected until a person has chosen once. A tier other than
 * the suggestion asks why, and both stay on the record (rule 12). A tier other than the one the
 * plan was drafted for is recorded and the plan redrawn for it, so a person never approves a
 * plan drafted for a tier they didn't pick.
 */
export function ConfirmTierPlanForm({
  rfpId,
  actorName = "Nikki Parker",
  recommendedTier,
  plannedTier,
  assignedTier = null,
  held = false,
  submit,
  firstDrafts,
}: {
  rfpId: string;
  actorName?: string;
  recommendedTier: string;
  /** The tier the plan on the page was drafted for. */
  plannedTier: string | null;
  /** A tier a person already recorded: shown chosen, since it is theirs. */
  assignedTier?: string | null;
  /** Kick-off answers are recorded, so there is no kick-off to waive. */
  held?: boolean;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
  /** What confirming starts: the first drafts, how many and what they cost (FirstDraftsNote). */
  firstDrafts?: React.ReactNode;
}) {
  const [tier, setTier] = useState(assignedTier ?? "");
  const [override, setOverride] = useState("");
  const [waiver, setWaiver] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  // D-100: on Today the act is held for Undo, and Undo puts back what was chosen and written.
  const { pending, run } = useActSubmit(rfpId, submit, () => setOverride(""), {
    snapshot: () => ({ tier, override, waiver }),
    restore: (d) => {
      setTier(d.tier);
      setOverride(d.override);
      setWaiver(d.waiver);
    },
  });
  const differs = tier !== "" && tier !== recommendedTier && tier !== assignedTier;
  const redraw = tier !== "" && !!plannedTier && tier !== plannedTier;
  const missing = !tier ? "Choose a tier." : differs && !override.trim() ? "Say why this differs from the suggestion." : null;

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
        if (!redraw && waiver.trim()) fd.set("kickoff_waiver_reason", waiver.trim());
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
              {t === recommendedTier && <span className={SUGGESTED}>suggested</span>}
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
          <Textarea id={`${ids}-override`} value={override} onChange={(e) => setOverride(e.target.value)} className="min-h-14" placeholder="What about this pursuit the suggestion didn't weigh" />
        </div>
      )}

      {redraw ? (
        <p className={HELP}>
          The plan was drafted for {label(plannedTier).toLowerCase()}. This records {label(tier).toLowerCase()} and redraws the plan for it; you confirm the new plan here.
        </p>
      ) : held ? (
        <p className={HELP}>The kick-off answers are on the record. Confirming moves the RFP into drafting. {firstDrafts ?? "First drafts start on what the library covers."}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-waiver`} className={FIELD_LABEL}>
            Why there was no kick-off <Optional />
          </label>
          <input
            id={`${ids}-waiver`}
            value={waiver}
            onChange={(e) => setWaiver(e.target.value)}
            autoComplete="off"
            placeholder="Held offline with the team"
            className="h-8 w-full rounded-sm border border-input bg-surface px-2 text-table outline-offset-2 placeholder:text-tertiary focus-visible:focus-ring"
          />
          <p className={HELP}>No kick-off answers are recorded, so confirming notes the kick-off as skipped. It moves the RFP into drafting. {firstDrafts ?? "First drafts start on what the library covers."}</p>
        </div>
      )}

      <ActFooter act={redraw ? "Record tier and redraw the plan" : "Confirm tier and plan"} actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
