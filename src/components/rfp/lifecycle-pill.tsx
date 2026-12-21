"use client";

import { label } from "@/components/rfp/labels";
import { StatePill } from "@/components/tsi/state-pill";
import { lifecycleWord } from "@/lib/rfp/state-words";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { Tip } from "@/components/tsi/tip";


/**
 * An RFP's state reads as the stage it is in, in the stage bar's words. A
 * closed RFP reads as how it ended. The detailed lifecycle state is the tooltip.
 */
export function LifecyclePill({ state, className }: { state: string | null | undefined; className?: string }) {
  const team = useTeamFeatures();
  if (!state) return <StatePill state={null} className={className} />;
  const closed = state.endsWith("_closed");
  const text = lifecycleWord(state, team);
  return (
    <Tip plain text={closed ? undefined : label(state)}><span className="inline-flex">
      <StatePill state={state} className={className}>
        {text}
      </StatePill>
    </span></Tip>
  );
}
