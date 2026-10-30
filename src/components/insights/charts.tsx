import { usdCompact } from "@/lib/format/money";
import { cn } from "@/lib/utils";
import type { QuarterResult, StageCount } from "@/lib/insights/leadership";
import { quarterKey } from "@/lib/insights/members";
import { RECEDE, SERIES } from "./format";
import { BarList, BarRow, opener, type Opener } from "./parts";

/**
 * Insights charts, all on the one bar row (D-327 part c): a neutral data ramp (ink, then the gray that
 * recedes), so blue stays for focus and activity; thin marks with 2px data ends; every value printed.
 * A row with something in it opens the panel of what it counts.
 */

const stageDetail = (s: StageCount) =>
  `${s.label}: ${s.count} ${s.count === 1 ? "RFP" : "RFPs"}${s.valued > 0 ? `, ${usdCompact(s.value_usd)} estimated${s.valued < s.count ? ` (${s.valued} of ${s.count} valued)` : ""}` : ""}`;

/**
 * Open RFPs by stage, in process order. The label, a thin bar on the ink ramp and the printed value line
 * up like a table, and an empty stage shows no mark at all.
 */
export function StageChart({ stages, open }: { stages: StageCount[]; open?: Opener }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <BarList label="Open RFPs by stage">
      {stages.map((s) => (
        // A stage with RFPs in it lists them; an empty one is a plain row with no hover.
        <BarRow
          key={s.key}
          label={s.label}
          quiet={s.count === 0}
          max={max}
          segments={[{ value: s.count }]}
          {...opener(open, `stage:${s.key}`, s.count > 0)}
          ariaLabel={s.count > 0 ? `${stageDetail(s)}. List them` : undefined}
          title={stageDetail(s)}
          value={
            <>
              <span className={cn(s.count > 0 && "font-semibold text-foreground")}>{s.count}</span>
              {s.valued > 0 && <span> · {usdCompact(s.value_usd)}</span>}
              <span className="sr-only"> {s.count === 1 ? "RFP" : "RFPs"}</span>
            </>
          }
        />
      ))}
    </BarList>
  );
}

/** Won and lost per quarter, oldest first: won in ink, lost in the gray that recedes, the win rate printed. */
export function QuarterChart({ quarters, open }: { quarters: QuarterResult[]; open?: Opener }) {
  const max = Math.max(1, ...quarters.map((q) => q.won + q.lost));
  return (
    <BarList label="Won and lost by quarter" labelWidth="5rem">
      {quarters.map((q) => {
        const decided = q.won + q.lost;
        const words = decided ? `${q.won} won · ${q.lost} lost · ${Math.round((q.won / decided) * 100)}% won` : "No outcomes";
        return (
          <BarRow
            key={q.label}
            label={q.label}
            quiet={decided === 0}
            max={max}
            segments={[
              { value: q.won, color: SERIES },
              { value: q.lost, color: RECEDE },
            ]}
            {...opener(open, `quarter:${quarterKey(q.label)}`, decided > 0)}
            ariaLabel={`${q.label}: ${words}${decided ? ". List them" : ""}`}
            value={<span className={cn(decided > 0 && "text-foreground")}>{words}</span>}
          />
        );
      })}
    </BarList>
  );
}
