import { fmt } from "@/components/library/labels";
import { Clock, ClockAlert } from "lucide-react";
import Link from "next/link";
import { formatDeadline } from "@/components/rfp/dates";
import { StatePill } from "@/components/tsi/state-pill";
import type { DueRow, LeadershipInsights } from "@/lib/insights/leadership";
import { SCHEDULE_WORD } from "@/lib/rfp/portfolio-views";
import { RISK_EXPLAIN } from "@/lib/shell/prioritize";
import { cn } from "@/lib/utils";
import { QuarterChart, StageChart } from "./charts";
import { money } from "./format";
import { Card, Key, Quiet, Tile, Tiles } from "./parts";

/**
 * Insights › Leadership. Four numbers, then three panels. Kept deliberately small: every panel
 * answers a question leadership asks weekly, and a panel with nothing to show says so plainly.
 */
export function LeadershipView({ data: d }: { data: LeadershipInsights }) {
  const decided = d.win.won + d.win.lost;
  const nextDue = d.due.find((r) => r.days >= 0);
  const anyOutcome = d.quarters.some((q) => q.won + q.lost > 0);

  return (
    <div className="flex max-w-6xl flex-col gap-4">
      <Tiles>
        <Tile
          label="Active RFPs"
          value={fmt(d.active.count)}
          href="/rfps"
          sub={d.active.valued > 0 ? `${money(d.active.value_usd)} estimated${d.active.valued < d.active.count ? `, ${d.active.valued} of ${d.active.count} valued` : ""}` : "No estimated values yet"}
        />
        <Tile
          label="Due in 30 days"
          value={String(d.due_30)}
          sub={
            d.due_30 === 0 ? (
              "Nothing due this month"
            ) : (
              <>
                {d.at_risk_30 > 0 ? <span className="font-medium text-gov-contradicts">{d.at_risk_30} at risk</span> : "None at risk"}
                {nextDue && ` · next ${formatDeadline(nextDue.submission_deadline, null).replace(/, \d{4}$/, "")}`}
              </>
            )
          }
        />
        <Tile
          label="Win rate"
          value={d.win.rate === null ? "None yet" : `${Math.round(d.win.rate * 100)}%`}
          muted={d.win.rate === null}
          sub={decided > 0 ? `${d.win.won} won of ${decided} decided` : "Starts with the first recorded award"}
        />
        <Tile
          label="Intake to submission"
          value={d.cycle.median_days === null ? "None yet" : String(Math.round(d.cycle.median_days))}
          unit={d.cycle.median_days === null ? undefined : "days"}
          muted={d.cycle.median_days === null}
          sub={d.cycle.submitted > 0 ? `Median of ${d.cycle.submitted} ${d.cycle.submitted === 1 ? "submission" : "submissions"} this year` : "Measured once a submission receipt is recorded"}
        />
      </Tiles>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Where the open RFPs are" note="Count and estimated value by stage">
          {d.active.count === 0 ? <Quiet>No RFP is open. New RFPs arrive through Intake.</Quiet> : <StageChart stages={d.stages} />}
        </Card>
        <Card
          title="Wins and losses by quarter"
          note="Latest outcome per RFP, win rate under each quarter"
          legend={
            anyOutcome && (
              <span className="flex items-center gap-3 text-xs text-muted-foreground">
                <Key color="var(--chart-3)">Won</Key>
                <Key color="var(--chart-5)">Lost</Key>
              </span>
            )
          }
        >
          {anyOutcome ? (
            <QuarterChart quarters={d.quarters} />
          ) : (
            <Quiet>No outcome recorded in the last four quarters. Outcomes are recorded under Submit › Checklist once an award is announced.</Quiet>
          )}
        </Card>
      </div>

      <Card title="Due in the next 45 days" note="Soonest first. Answers approved counts the latest version of each answer.">
        {d.due.length === 0 ? <Quiet>Nothing is due in the next 45 days.</Quiet> : <DueTable rows={d.due} />}
      </Card>
    </div>
  );
}

function DueTable({ rows }: { rows: DueRow[] }) {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="w-full min-w-[720px] table-fixed text-[13px]">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="w-[34%] px-4 py-1.5 font-medium">RFP</th>
            <th className="w-[18%] px-4 py-1.5 font-medium">Due</th>
            <th className="w-[18%] px-4 py-1.5 font-medium">State</th>
            <th className="w-[18%] px-4 py-1.5 font-medium">Answers approved</th>
            <th className="w-[12%] px-4 py-1.5 font-medium">Schedule</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const late = r.days < 0;
            const risky = late || r.schedule !== "green";
            const Icon = risky ? ClockAlert : Clock;
            const pct = r.answers ? Math.round((r.approved / r.answers) * 100) : 0;
            return (
              <tr key={r.rfp_id} className="border-b border-border last:border-0 hover:bg-surface-hover">
                <td className="px-4 py-2">
                  <Link href={`/rfps/${r.rfp_id}`} className="block truncate font-medium outline-none hover:underline focus-visible:underline" title={r.short_name}>
                    {r.short_name}
                  </Link>
                </td>
                <td className="px-4 py-2 whitespace-nowrap tabular-nums">
                  {formatDeadline(r.submission_deadline, r.submission_timezone)}
                  <span className={cn("block text-xs", late ? "font-medium text-gov-contradicts" : "text-muted-foreground")}>
                    {late ? `Overdue by ${-r.days} ${r.days === -1 ? "day" : "days"}` : r.days === 0 ? "Today" : `In ${r.days} ${r.days === 1 ? "day" : "days"}`}
                  </span>
                </td>
                <td className="px-4 py-2">
                  <StatePill state={r.lifecycle_state} />
                </td>
                <td className="px-4 py-2">
                  {r.answers === 0 ? (
                    <span className="text-muted-foreground">No answers yet</span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-hover">
                        <span className="block h-full rounded-full bg-chart-3" style={{ width: `${pct}%` }} />
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {r.approved} of {r.answers}
                      </span>
                    </span>
                  )}
                </td>
                <td className="px-4 py-2">
                  <span className={cn("flex items-center gap-1 text-xs", risky ? "text-foreground" : "text-muted-foreground")} title={late ? "The deadline has passed." : RISK_EXPLAIN[r.schedule]}>
                    <Icon aria-hidden className="size-3 shrink-0" />
                    {late ? "Overdue" : SCHEDULE_WORD[r.schedule]}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
