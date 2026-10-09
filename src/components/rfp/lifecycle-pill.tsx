import { label } from "@/components/rfp/labels";
import { StatePill } from "@/components/tsi/state-pill";
import { stageLabel, stageOfState } from "./stages";
import { Tip } from "@/components/tsi/tip";

/** Design audit B8: how a closed RFP ended, in one word ("Lost", not "Lost closed"). */
const ENDED: Record<string, string> = {
  won_closed: "Won",
  lost_closed: "Lost",
  cancelled_closed: "Cancelled",
  withdrawn_closed: "Withdrawn",
  no_pursue_closed: "Not pursued",
};
export const endedWord = (state: string): string => ENDED[state] ?? label(state);

/**
 * Flow review FX-01: an RFP's state reads as the stage it is in, in the stage bar's words. A
 * closed RFP reads as how it ended. The detailed lifecycle state is the tooltip.
 */
export function LifecyclePill({ state, className }: { state: string | null | undefined; className?: string }) {
  if (!state) return <StatePill state={null} className={className} />;
  const closed = state.endsWith("_closed");
  const text = closed ? endedWord(state) : stageLabel(stageOfState(state));
  return (
    <Tip plain text={closed ? undefined : label(state)}><span className="inline-flex">
      <StatePill state={state} className={className}>
        {text}
      </StatePill>
    </span></Tip>
  );
}
