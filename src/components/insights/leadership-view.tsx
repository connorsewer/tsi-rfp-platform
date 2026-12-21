import { lateWords } from "@/lib/rfp/deadline-state";
import { LateMark } from "@/components/tsi/deadline-chip";
import { usdCompact } from "@/lib/format/money";
import { ClockAlert } from "lucide-react";
import Link from "@/components/ui/link";
import { deadlineShort } from "@/lib/format/deadline";
import { Meter } from "@/components/tsi/meter";
import { LifecyclePill } from "@/components/rfp/lifecycle-pill";
import { lifecycleWord } from "@/lib/rfp/state-words";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DueRow, LeadershipInsights } from "@/lib/insights/leadership";
import { DUE_WINDOW_DAYS, PREVIOUS_LABEL, type Period } from "@/lib/insights/filter-words";
import { NO_RESULT_AFTER_DAYS } from "@/lib/insights/no-result";
import { SCHEDULE_WORD } from "@/lib/rfp/portfolio-views";
import { RISK_EXPLAIN } from "@/lib/shell/prioritize";
import { QuarterChart, StageChart } from "./charts";
import { FunnelChart, PassReasons } from "./funnel";
import { RECEDE, SERIES } from "./format";
import { ChartCard, Key, Tile, Tiles, type Opener } from "./parts";
import { dueWords } from "@/lib/insights/members";
import { Tip } from "@/components/tsi/tip";

/**
 * Insights › Leadership. Four numbers, then three panels. Kept deliberately small: every panel
 * answers a question leadership asks weekly, and a panel with nothing to show says so plainly.
 */
export { dueWords } from "@/lib/insights/members";

/** D-327, Design MUST 2: "12 months before: 25%", or "none yet" when that period has nothing, never 0%. */
export const before = (period: Period, v: string | null) => (period === "all" ? null : `${PREVIOUS_LABEL[period]}: ${v ?? "none yet"}`);
const pct = (r: number | null) => (r === null ? null : `${Math.round(r * 100)}%`);
/** What the cycle tile's median spans: the card's own 12 months on All time, else the period. */
const CYCLE_SPAN: Record<Period, string> = { all: "this year", "12m": "in the last 12 months", quarter: "this quarter" };

export function LeadershipView({
  data: d,
  noResult = 0,
  period = "all",
  open,
  own,
}: {
  data: LeadershipInsights;
  /** D-355: the viewer's own RFPs (`isPersonsOwn`): their late marks are blue, as in the header and the rail. */
  own?: ReadonlySet<string>;
  /** D-326: bids sent long ago with no result, which the rate leaves out. */
  noResult?: number;
  /** D-327: the filter row's Period. */
  period?: Period;
  /** D-327 part c: rows open the panel of what they count. */
  open?: Opener;
}) {
  // Design: live cards say they are as of today once a Period is chosen; outcome cards name the date they count by.
  const asOfToday = period !== "all" ? "As of today. " : "";
  const decided = d.win.won + d.win.lost;
  // A late RFP is counted as late (leadership.ts), so the tile and the list under it agree.
  const tile = { due: d.due_30, late: d.late_30, atRisk: d.at_risk_30 };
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
              d.live.valued > 0 ? `${usdCompact(d.live.value_usd)} estimated${d.live.valued < d.live.count ? `, ${d.live.valued} of ${d.live.count} valued` : ""}` : null,
              d.funnel.awaiting.count > 0 ? `${d.funnel.awaiting.count} more awaiting outcome` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          }
        />
        <Tile
          label={`Due in ${DUE_WINDOW_DAYS} days`}
          value={tile.due}
          sub={
            tile.due === 0 && tile.late === 0 ? (
              "Nothing due this month"
            ) : (
              <>
                {tile.late > 0 && (
                  <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                    <ClockAlert aria-hidden className="size-3" />
                    {tile.late} late
                  </span>
                )}
                {tile.late > 0 && tile.due > 0 && " · "}
                {tile.due > 0 && (tile.atRisk > 0 ? <span className="font-semibold text-foreground">{tile.atRisk} at risk</span> : "None at risk")}
                {nextDue && ` · next ${deadlineShort(nextDue.submission_deadline, null)}`}
              </>
            )
          }
        />
        <Tile
          label="Win rate"
          value={d.win.rate}
          // D-326: while bids sent long ago have no result, the tile opens Data to fix, where they are listed.
          href={noResult > 0 || d.win.unsettled > 0 ? "/insights?view=fix" : decided > 0 ? "/rfps?view=closed" : undefined}
          format={{ style: "percent", maximumFractionDigits: 0 }}
          sub={
            [
              decided > 0 ? `${d.win.won} won of ${decided} with a final result` : null,
              d.win.unsettled > 0 ? `${d.win.unsettled} waiting on the CRM` : null,
              noResult > 0 ? `${noResult} with no result after ${NO_RESULT_AFTER_DAYS} days` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          }
          // Design: what the period counts by, and the period before, each on its own line (they wrap badly on a phone).
          more={[period !== "all" && "By date confirmed", d.before && before(period, pct(d.before.win.rate))]}
        />
        <Tile
          label="Days from intake to submission"
          value={d.cycle.median_days === null ? null : Math.round(d.cycle.median_days)}
          unit="days"
          sub={d.cycle.submitted > 0 ? `Median of ${d.cycle.submitted} ${d.cycle.submitted === 1 ? "submission" : "submissions"} ${CYCLE_SPAN[period]}` : null}
          more={[period !== "all" && "By submission date", d.before && before(period, d.before.cycle.median_days === null ? null : `${Math.round(d.before.cycle.median_days)} days`)]}
        />
      </Tiles>

      <div className="grid items-start gap-x-12 gap-y-10 @4xl:grid-cols-2">
        <ChartCard download={{ view: "leadership", card: "stages" }} title="Where the open RFPs are" note={asOfToday ? "As of today" : undefined} empty={d.active.count === 0 && "No RFP open"}>
          <StageChart stages={d.stages} open={open} />
        </ChartCard>
        <ChartCard
          download={{ view: "leadership", card: "quarters" }}
          title="Wins and losses by quarter"
          note="Last 4 quarters, by the date each outcome was confirmed. Latest outcome per RFP"
          empty={!anyOutcome && "No outcome yet"}
          legend={
            anyOutcome && (
              <span className="flex items-center gap-3 text-meta text-muted-foreground">
                <Key color={SERIES}>Won</Key>
                <Key color={RECEDE}>Lost</Key>
              </span>
            )
          }
        >
          <QuarterChart quarters={d.quarters} open={open} />
        </ChartCard>
      </div>

      {d.funnel.steps[0].count > 0 && (
        <div className="grid items-start gap-x-12 gap-y-10 @4xl:grid-cols-2">
          <ChartCard download={{ view: "leadership", card: "funnel" }} title="From received to won" note={period !== "all" ? "Counted by the date each RFP was received" : undefined}>
            <FunnelChart funnel={d.funnel} open={open} />
          </ChartCard>
          <ChartCard download={{ view: "leadership", card: "pass-reasons" }} title="Why bids were passed" note={`${d.funnel.passed} passed, by the reason recorded with the decision${period !== "all" ? ". Counted by the date each RFP was received" : ""}`} empty={d.funnel.passed === 0 && "None passed yet"}>
            <PassReasons funnel={d.funnel} open={open} />
          </ChartCard>
        </div>
      )}

      <ChartCard download={{ view: "leadership", card: "due" }} title={tile.late > 0 ? `Late and due in the next ${DUE_WINDOW_DAYS} days` : `Due in the next ${DUE_WINDOW_DAYS} days`} note={asOfToday ? "As of today" : undefined} table empty={d.due.length === 0 && "Nothing due"}>
        <DueTable rows={d.due} own={own} label={tile.late > 0 ? `Late and due in the next ${DUE_WINDOW_DAYS} days` : `Due in the next ${DUE_WINDOW_DAYS} days`} />
      </ChartCard>
    </div>
  );
}

function DueTable({ rows, label, own }: { rows: DueRow[]; label: string; own?: ReadonlySet<string> }) {
  return (
    // On a phone each RFP is a phone row (D-286): its name on its own line, the due words, its state and answers, and schedule under it.
    <Table fixed stack inset="card" frameClassName="border-t border-divider" aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>RFP</TableHead>
          <TableHead className="w-[8.5rem]">Due</TableHead>
          <TableHead hide="2xl" className="w-[16%]">
            State
          </TableHead>
          <TableHead hide="xl" className="w-[9rem]">
            Questions done
          </TableHead>
          <TableHead className="w-[9rem]">Schedule</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const late = r.late;
          const schedule = r.schedule;
          return (
            <TableRow key={r.rfp_id} className="[&>td]:align-top">
              <TableCell stack="lead" className="max-w-0">
                <Link href={`/rfps/${r.rfp_id}`} className="block truncate rounded-xs outline-none hover:underline focus-visible:focus-ring max-sm:whitespace-normal" title={r.short_name}>
                  {r.short_name}
                </Link>
              </TableCell>
              <TableCell stack="meta" className="max-w-0">
                <span className="block max-sm:inline">
                  {deadlineShort(r.submission_deadline, r.submission_timezone)}
                </span>
                {/* Late is said here once, whole: the Schedule cell stays empty for a late RFP. */}
                {late ? (
                  <span className="mt-0.5 block max-sm:mt-0 max-sm:ml-1 max-sm:inline-block"><LateMark size="sm" words={lateWords(Math.min(r.days, 0))} mine={!!own?.has(r.rfp_id)} /></span>
                ) : (
                  <span className="block text-meta whitespace-nowrap text-muted-foreground max-sm:inline max-sm:before:content-['_·_']">{dueWords(r.days)}</span>
                )}
                {/* When the State and Questions done columns drop (the same widths), the row says them here, as one more line. */}
                <span className="hidden text-meta text-muted-foreground @max-2xl:block">
                  {r.lifecycle_state && <span className="after:content-['_·_'] @xl:after:content-none">{lifecycleWord(r.lifecycle_state, teamFeaturesOn())}</span>}
                  <span className="@xl:hidden">{r.questions === 0 ? "No questions yet" : `${r.done} of ${r.questions} questions done`}</span>
                  {r.written > 0 && r.done !== r.approved && <span className="block @xl:hidden">Written answers approved: {r.approved} of {r.written}</span>}
                </span>
              </TableCell>
              <TableCell hide="2xl">
                <LifecyclePill state={r.lifecycle_state} />
              </TableCell>
              <TableCell hide="xl">
                {r.questions === 0 ? (
                  <span className="text-muted-foreground">No questions yet</span>
                ) : (
                  <>
                    <Meter value={r.done} max={r.questions} label={`${r.short_name}: questions done`} valueText={`${r.done} of ${r.questions}`} barClassName="w-16" />
                    {/* D-480: a filled slot is done with no approval; the written answers' own count shows only when the two differ. */}
                    {r.written > 0 && r.done !== r.approved && (
                      <span className="mt-0.5 block text-meta text-pretty text-muted-foreground">Written answers approved: {r.approved} of {r.written}</span>
                    )}
                  </>
                )}
              </TableCell>
              <TableCell stack="meta">
                {late ? null : schedule && schedule !== "green" ? (
                  <Tip plain text={RISK_EXPLAIN[schedule]}><span className="inline-flex items-center gap-1 text-meta whitespace-nowrap">
                    <ClockAlert aria-hidden className="size-3 shrink-0" />
                    {SCHEDULE_WORD[schedule]}
                  </span></Tip>
                ) : schedule ? (
                  <Tip plain text={RISK_EXPLAIN[schedule]}><span className="text-meta whitespace-nowrap text-muted-foreground">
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
