import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { GovernanceChip as TsiGovernanceChip } from "@/components/tsi/governance-chip";
import { encode, type GovFamily } from "@/components/tsi/governance-map";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { StatePill } from "@/components/tsi/state-pill";

/*
 * WO-UI-03 shims. These names and props stay so every page keeps compiling;
 * they render the components in components/tsi. WO-UI-37 removes them.
 */

/** Lifecycle state: a neutral pill (workflow state never uses governance hues). */
export function StateChip({ state }: { state: RfpLifecycleState | string | null }) {
  if (!state) return <span className="text-muted-foreground">Not set</span>;
  return <StatePill state={state} />;
}

/** Trust status on every library item. */
export function TrustChip({ status }: { status: string }) {
  const e = encode("trust", status);
  return <TsiGovernanceChip family={e.family} label={e.label} icon={e.icon} />;
}

export type Verdict = "green" | "amber" | "red" | "blocked";

const VERDICT_FAMILY: Record<Verdict, GovFamily> = {
  green: "supports",
  amber: "unverified",
  red: "contradicts",
  blocked: "blocked",
};

/** Governance verdict. The tooltip says what the verdict means; the label says it too. */
export function GovernanceChip({ verdict, children, explain }: { verdict: Verdict; children: React.ReactNode; explain?: string }) {
  const chip = <TsiGovernanceChip family={VERDICT_FAMILY[verdict]} label={children} />;
  if (!explain) return chip;
  return (
    <Tooltip>
      <TooltipTrigger className="rounded-xs outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">{chip}</TooltipTrigger>
      <TooltipContent>{explain}</TooltipContent>
    </Tooltip>
  );
}

/** Every policy value carries this, wherever it appears. */
export function PendingApprovalChip({ approver }: { approver?: string } = {}) {
  return <PendingApproval approver={approver} />;
}
