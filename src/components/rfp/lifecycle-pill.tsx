import { label } from "@/components/rfp/labels";
import { StatePill } from "@/components/tsi/state-pill";
import { stageLabel, stageOfState } from "./stages";

/**
 * Flow review FX-01: an RFP's state reads as the stage it is in, in the stage bar's words. A
 * closed RFP reads as how it ended. The detailed lifecycle state is the tooltip.
 */
export function LifecyclePill({ state, className }: { state: string | null | undefined; className?: string }) {
  if (!state) return <StatePill state={null} className={className} />;
  const closed = state.endsWith("_closed");
  const text = closed ? label(state) : stageLabel(stageOfState(state));
  return (
    <span title={closed ? undefined : label(state)} className="inline-flex">
      <StatePill state={state} className={className}>
        {text}
      </StatePill>
    </span>
  );
}
