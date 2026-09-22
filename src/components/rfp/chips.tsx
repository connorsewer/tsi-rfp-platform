import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { label } from "./labels";

const CHIP = "inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-xs font-semibold whitespace-nowrap";

/** Lifecycle state. Closed states read quieter; active states carry the accent. */
export function StateChip({ state }: { state: RfpLifecycleState | string | null }) {
  if (!state) return <span className="text-muted-foreground">—</span>;
  const closed = state.endsWith("_closed");
  return (
    <span className={`${CHIP} ${closed ? "border-border bg-muted text-muted-foreground" : "border-border bg-card text-foreground"}`}>
      {label(state)}
    </span>
  );
}

/** Trust status on every library item. "Not approved" is the honest label for imported content. */
export function TrustChip({ status }: { status: string }) {
  const approved = status === "approved_trusted" || status === "approved_with_conditions";
  const rejected = status === "rejected" || status === "stale" || status === "superseded";
  const tone = approved
    ? "border-gov-green/35 bg-gov-green-tint text-gov-green"
    : rejected
      ? "border-gov-red/35 bg-gov-red-tint text-gov-red"
      : "border-gov-amber/35 bg-gov-amber-tint text-gov-amber";
  return <span className={`${CHIP} ${tone}`}>{label(status)}</span>;
}

export type Verdict = "green" | "amber" | "red" | "blocked";

const VERDICT_TONE: Record<Verdict, string> = {
  green: "border-gov-green/35 bg-gov-green-tint text-gov-green",
  amber: "border-gov-amber/35 bg-gov-amber-tint text-gov-amber",
  red: "border-gov-red/35 bg-gov-red-tint text-gov-red",
  blocked: "border-gov-blocked bg-gov-blocked text-gov-blocked-foreground",
};

/** Governance verdict. The tooltip says what the colour means; the label says it too. */
export function GovernanceChip({ verdict, children, explain }: { verdict: Verdict; children: React.ReactNode; explain?: string }) {
  const chip = <span className={`${CHIP} ${VERDICT_TONE[verdict]}`}>{children}</span>;
  if (!explain) return chip;
  return (
    <Tooltip>
      <TooltipTrigger className="rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
        {chip}
      </TooltipTrigger>
      <TooltipContent>{explain}</TooltipContent>
    </Tooltip>
  );
}

/** Every policy value carries this, wherever it appears. */
export function PendingApprovalChip() {
  return <span className={`${CHIP} border-gov-amber/35 bg-gov-amber-tint text-gov-amber`}>Pending approval</span>;
}
