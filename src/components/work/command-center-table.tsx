import Link from "next/link";
import { StateChip } from "@/components/rfp/chips";
import { formatDeadline } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PRIORITY_FORMULA, PRIORITY_LEVELS, RISK_EXPLAIN, handoffCard, priorityLevel, riskLevel, type HandoffSubject, type RiskLevel } from "@/lib/shell/prioritize";
import { HandoffDrawer } from "./handoff-drawer";

export interface CommandCenterRow extends HandoffSubject {
  rfp_id: string;
  support_tier: string | null;
  package_completeness_state: string;
  open_gate_count: number;
  at_risk_milestone_count: number;
  awaiting_sme_count: number;
}

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

const RISK_TONE: Record<RiskLevel, string> = {
  red: "border-gov-red/35 bg-gov-red-tint text-gov-red",
  amber: "border-gov-amber/35 bg-gov-amber-tint text-gov-amber",
  green: "border-gov-green/35 bg-gov-green-tint text-gov-green",
};

function RiskChip({ level }: { level: RiskLevel }) {
  return (
    <Tooltip>
      <TooltipTrigger className="rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
        <span className={`inline-flex items-center rounded-sm border px-2 py-0.5 text-xs font-semibold ${RISK_TONE[level]}`}>
          {level === "red" ? "At risk" : level === "amber" ? "Watch" : "On track"}
        </span>
      </TooltipTrigger>
      <TooltipContent>{RISK_EXPLAIN[level]}</TooltipContent>
    </Tooltip>
  );
}

/** A count that is zero reads as quiet; anything above zero is the point of the column. */
function Count({ value, unit }: { value: number; unit: string }) {
  if (value === 0) return <span className="tabular-nums text-muted-foreground">0</span>;
  return (
    <span className="tabular-nums font-semibold">
      {value}
      <span className="sr-only"> {unit}</span>
    </span>
  );
}

/**
 * Every field the spec's active-RFP row carries and this demo can compute, so a
 * backup person never has to open the RFP to know where it stands.
 */
export function CommandCenterTable({ rows, now }: { rows: readonly CommandCenterRow[]; now?: Date }) {
  return (
    <table className="w-full min-w-[1320px] border-collapse">
      <caption className="sr-only">RFPs in priority order. {PRIORITY_FORMULA}</caption>
      <thead>
        <tr className="border-b border-border">
          <th scope="col" className={TH}>
            <Tooltip>
              <TooltipTrigger className="rounded-sm underline decoration-dotted decoration-from-font underline-offset-4 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                Priority
              </TooltipTrigger>
              <TooltipContent className="max-w-sm text-pretty">{PRIORITY_FORMULA}</TooltipContent>
            </Tooltip>
          </th>
          <th scope="col" className={TH}>Name</th>
          <th scope="col" className={TH}>Issuer</th>
          <th scope="col" className={TH}>Owner</th>
          <th scope="col" className={TH}>State</th>
          <th scope="col" className={TH}>Risk</th>
          <th scope="col" className={TH}>Tier</th>
          <th scope="col" className={TH}>Deadline</th>
          <th scope="col" className={TH}>Next action</th>
          <th scope="col" className={TH}>Blocker</th>
          <th scope="col" className={TH}>Package</th>
          <th scope="col" className={`${TH} text-right`}>Gates</th>
          <th scope="col" className={`${TH} text-right`}>Milestones</th>
          <th scope="col" className={TH}>Handoff</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const level = priorityLevel(row, now);
          const risk = riskLevel(row, now);
          const levelMeta = PRIORITY_LEVELS.find((l) => l.level === level);
          return (
            <tr key={row.rfp_id} className="border-b border-border last:border-0 hover:bg-muted/60">
              <td className={`${TD} whitespace-nowrap`}>
                <Tooltip>
                  <TooltipTrigger className="rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="tabular-nums font-semibold">{level}</span>
                      <span className="text-xs text-muted-foreground">{levelMeta?.label}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs text-pretty">{levelMeta?.explain}</TooltipContent>
                </Tooltip>
              </td>
              <th scope="row" className={`${TD} max-w-xs text-left font-semibold`}>
                <Link
                  href={`/rfps/${row.rfp_id}`}
                  className="rounded-sm text-foreground underline-offset-4 outline-offset-2 hover:text-accent-strong hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="line-clamp-2">{row.rfp_name}</span>
                </Link>
              </th>
              <td className={TD}>{row.issuer_name}</td>
              <td className={`${TD} text-muted-foreground`}>
                {row.owner_name ?? <span className="text-gov-amber">Unassigned</span>}
                <span className="mt-0.5 block text-xs">Lead: {row.lead_name ?? "Unassigned"}</span>
              </td>
              <td className={TD}><StateChip state={row.lifecycle_state} /></td>
              <td className={TD}><RiskChip level={risk} /></td>
              <td className={TD}>{row.support_tier ? label(row.support_tier) : <span className="text-muted-foreground">Not assigned</span>}</td>
              <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatDeadline(row.submission_deadline, row.submission_timezone ?? null)}</td>
              <td className={TD}>
                <span className="line-clamp-2">{row.next_action ?? <span className="text-muted-foreground">None set</span>}</span>
                {row.next_action_due_at && (
                  <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">{formatDeadline(row.next_action_due_at, null)}</span>
                )}
              </td>
              <td className={TD}>
                {row.blocker ? (
                  <span className="inline-flex items-center rounded-sm bg-gov-blocked px-2 py-0.5 text-xs font-semibold text-gov-blocked-foreground">{row.blocker}</span>
                ) : (
                  <span className="text-muted-foreground">None</span>
                )}
              </td>
              <td className={`${TD} text-muted-foreground`}>{label(row.package_completeness_state)}</td>
              <td className={`${TD} text-right`}><Count value={row.open_gate_count} unit="unresolved gates" /></td>
              <td className={`${TD} text-right`}><Count value={row.at_risk_milestone_count} unit="milestones at risk" /></td>
              <td className={TD}>
                <HandoffDrawer rfp_name={row.rfp_name} card={handoffCard(row, now)} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
