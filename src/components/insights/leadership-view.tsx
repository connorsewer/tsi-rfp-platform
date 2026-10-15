import { usdCompact } from "@/lib/format/money";
import { ClockAlert } from "lucide-react";
import Link from "next/link";
import { formatDeadline } from "@/components/rfp/dates";
import { Meter } from "@/components/tsi/meter";
import { LifecyclePill } from "@/components/rfp/lifecycle-pill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DueRow, LeadershipInsights } from "@/lib/insights/leadership";
import { SCHEDULE_WORD } from "@/lib/rfp/portfolio-views";
import { RISK_EXPLAIN } from "@/lib/shell/prioritize";
import { cn } from "@/lib/utils";
import { QuarterChart, StageChart } from "./charts";
import { FunnelChart, PassReasons } from "./funnel";
import { RECEDE, SERIES } from "./format";
import { ChartCard, Key, Quiet, Tile, Tiles } from "./parts";
import { Tip } from "@/components/tsi/tip";

/**
 * Insights › Leadership. Four numbers, then three panels. Kept deliberately small: every panel
 * answers a question leadership asks weekly, and a panel with nothing to show says so plainly.
 */
export function LeadershipView({ data: d }: { data: LeadershipInsights }) {
  const decided = d.win.won + d.win.lost;
  const nextDue = d.due.find((r) => r.days >= 0);
  const anyOutcome = d.quarters.some((q) => q.won + q.lost > 0);

  return (
    <div className="flex flex-col gap-10">
      <Tiles>
        <Tile
          label="Live RFPs"
          value={d.live.count}
          href="/rfps"
          sub={
            [
              d.live.valued > 0 ? `${usdCompact(d.live.value_usd)} estimated${d.live.valued < d.live.count ? `, ${d.live.valued} of ${d.live.count} valued` : ""}` : d.live.count > 0 ? "No estimated values yet" : null,
              d.funnel.awaiting.count > 0 ? `${d.funnel.awaiting.count} more awaiting outcome` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "No estimated values yet"
          }
        />
        <Tile
          label="Due in 30 days"
          value={d.due_30}
          sub={
            d.due_30 === 0 ? (
              "Nothing due this month"
            ) : (
              <>
                {d.at_risk_30 > 0 ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                    <ClockAlert aria-hidden className="size-3" />
                    {d.at_risk_30} at risk
                  </span>
                ) : (
                  "None at risk"
                )}
                {nextDue && ` · next ${formatDeadline(nextDue.submission_deadline, null).replace(/, \d{4}$/, "")}`}
              </>
            )
          }
        />
        <Tile
          label="Win rate"
          value={d.win.rate}
          href={decided > 0 ? "/rfps?view=closed" : undefined}
          format={{ style: "percent", maximumFractionDigits: 0 }}
          sub={
            decided > 0
              ? `${d.win.won} won of ${decided} settled${d.win.unsettled > 0 ? ` · ${d.win.unsettled} waiting on the CRM` : ""}`
              : d.win.unsettled > 0
                ? `${d.win.unsettled} waiting on the CRM`
                : "Starts with the first recorded award"
          }
        />
        <Tile
          label="Intake to submission"
          value={d.cycle.median_days === null ? null : Math.round(d.cycle.median_days)}
          unit="days"
          sub={d.cycle.submitted > 0 ? `Median of ${d.cycle.submitted} ${d.cycle.submitted === 1 ? "submission" : "submissions"} this year` : "Measured once a submission receipt is recorded"}
        />
      </Tiles>

      <div className="grid gap-x-12 gap-y-10 @4xl:grid-cols-2">
        <ChartCard title="Where the open RFPs are" note="Count and estimated value by stage">
          {d.active.count === 0 ? <Quiet>No RFP is open. New RFPs arrive through Intake.</Quiet> : <StageChart stages={d.stages} />}
        </ChartCard>
        <ChartCard
          title="Wins and losses by quarter"
          note="Latest outcome per RFP, win rate under each quarter"
          legend={
            anyOutcome && (
              <span className="flex items-center gap-3 text-meta text-muted-foreground">
                <Key color={SERIES}>Won</Key>
                <Key color={RECEDE}>Lost</Key>
              </span>
            )
          }
        >
          {anyOutcome ? <QuarterChart quarters={d.quarters} /> : <Quiet>No outcome in the last four quarters. Record one on the RFP&rsquo;s Debrief when an award is announced.</Quiet>}
        </ChartCard>
      </div>

      {d.funnel.steps[0].count > 0 && (
        <div className="grid gap-x-12 gap-y-10 @4xl:grid-cols-2">
          <ChartCard title="From received to won" note="Every RFP in the app, and the share that reaches each step">
            <FunnelChart funnel={d.funnel} />
          </ChartCard>
          <ChartCard title="Why bids are passed" note={`${d.funnel.passed} passed, by the reason recorded with the decision`}>
            {d.funnel.passed === 0 ? <Quiet>No bid has been passed yet.</Quiet> : <PassReasons funnel={d.funnel} />}
          </ChartCard>
        </div>
      )}

      <ChartCard title="Due in the next 30 days" note="Soonest first. Approved counts the latest version of each answer.">
        {d.due.length === 0 ? <Quiet>Nothing is due in the next 30 days.</Quiet> : <DueTable rows={d.due} />}
      </ChartCard>
    </div>
  );
}

function DueTable({ rows }: { rows: DueRow[] }) {
  return (
    <Table fixed aria-label="Due in the next 30 days">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[34%]">RFP</TableHead>
          <TableHead className="w-[20%]">Due</TableHead>
          <TableHead hide="2xl" className="w-[16%]">
            State
          </TableHead>
          <TableHead hide="xl" className="w-[18%]">
            Answers approved
          </TableHead>
          <TableHead className="w-[12%]">Schedule</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const late = r.days < 0;
          const schedule = r.schedule;
          return (
            <TableRow key={r.rfp_id}>
              <TableCell className="max-w-0">
                <Link href={`/rfps/${r.rfp_id}`} className="block truncate rounded-xs outline-none hover:underline focus-visible:focus-ring" title={r.short_name}>
                  {r.short_name}
                </Link>
              </TableCell>
              <TableCell className="max-w-0">
                <span className="block">
                  {formatDeadline(r.submission_deadline, r.submission_timezone)}
                </span>
                <span className={cn("block truncate text-meta", late ? "font-semibold text-foreground" : "text-muted-foreground")}>
                  {late ? `Overdue by ${-r.days} ${r.days === -1 ? "day" : "days"}` : r.days === 0 ? "Today" : `In ${r.days} ${r.days === 1 ? "day" : "days"}`}
                </span>
              </TableCell>
              <TableCell hide="2xl">
                <LifecyclePill state={r.lifecycle_state} />
              </TableCell>
              <TableCell hide="xl">
                {r.answers === 0 ? (
                  <span className="text-muted-foreground">No answers yet</span>
                ) : (
                  <Meter value={r.approved} max={r.answers} label={`${r.short_name}: answers approved`} valueText={`${r.approved} of ${r.answers}`} barClassName="w-16" />
                )}
              </TableCell>
              <TableCell>
                {late || (schedule && schedule !== "green") ? (
                  <Tip plain text={late || !schedule ? "The deadline has passed." : RISK_EXPLAIN[schedule]}><span className="inline-flex items-center gap-1 text-meta">
                    <ClockAlert aria-hidden className="size-3 shrink-0" />
                    {late || !schedule ? "Overdue" : SCHEDULE_WORD[schedule]}
                  </span></Tip>
                ) : schedule ? (
                  <Tip plain text={RISK_EXPLAIN[schedule]}><span className="text-meta text-muted-foreground">
                    {SCHEDULE_WORD[schedule]}
                  </span></Tip>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
