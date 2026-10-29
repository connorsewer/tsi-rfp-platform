import { ClockAlert } from "lucide-react";
import type { BidLoad, FunctionReply, FunctionWork, TeamInsights, WorkKind } from "@/lib/insights/team";
import { count } from "@/lib/format/count";
import type { Period } from "@/lib/insights/filter-words";
import { cn } from "@/lib/utils";
import { BarList, BarRow, ChartCard, Key, opener, Tile, Tiles, type Opener } from "./parts";

/**
 * Insights › Team. What is waiting on each function, and how fast each answers. Grouped by
 * function first and the people in it second, the way Nikki assigns work.
 */

/** Days an expert has to answer before the question reads as slow. */
const REPLY_TARGET_DAYS = 3;

const KIND_WORDS: Record<WorkKind, [string, string]> = {
  tasks: ["task", "tasks"],
  sme: ["expert question", "expert questions"],
  reviews: ["review", "reviews"],
};

const days = (n: number) => count(n, "day");

/** What "submitted" spans on Bids by analyst: the card's own 12 months on All time, else the period (D-327). */
const SENT_SPAN: Record<Period, string> = { all: "in the last 12 months", "12m": "in the last 12 months", quarter: "this quarter" };

export function TeamView({ data: d, period = "all", open }: { data: TeamInsights; /** D-327: the filter row's Period. */ period?: Period; /** D-327 part c: rows open the panel of what they count. */ open?: Opener }) {
  const asOfToday = period !== "all" ? "As of today. " : "";
  return (
    <div className="flex flex-col gap-10">
      <Tiles>
        <Tile
          label="Open tasks"
          value={d.open_tasks}
          sub={
            d.open_tasks === 0 ? (
              "Nothing open"
            ) : d.overdue_tasks > 0 ? (
              <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                <ClockAlert aria-hidden className="size-3" />
                {d.overdue_tasks} past due
              </span>
            ) : (
              "None past due"
            )
          }
        />
        <Tile label="Expert questions waiting" value={d.sme_waiting} href={d.sme_waiting ? "/rfps?view=awaiting-sme" : undefined} sub={d.oldest_wait_days === null ? "No question is waiting" : d.oldest_wait_days === 0 ? "All sent today" : `Oldest sent ${days(d.oldest_wait_days)} ago`} />
        <Tile
          label="Expert reply time"
          value={d.reply_median_days}
          unit={d.reply_median_days === 1 ? "day" : "days"}
          sub={d.answered ? `Median of ${count(d.answered, "answer")}` : "Measured once an expert answers"}
          more={[period !== "all" && "By date answered"]}
        />
        <Tile label="Reviews waiting" value={d.reviews_waiting} sub={d.reviews_waiting ? "Open review links not yet answered" : "No review link is open"} />
      </Tiles>

      {d.bids.length > 0 && (
        <ChartCard
          download={{ view: "team", card: "bids" }}
          title="Bids by analyst"
          note={`Live bids each person writes, and bids they submitted ${SENT_SPAN[period]}${period !== "all" ? ", counted by the deadline" : ""}`}
          legend={
            <span className="flex flex-wrap items-center gap-3 text-meta text-muted-foreground">
              {BID_SERIES.map((s) => (
                <Key key={s.key} color={s.color}>
                  {s.key === "submitted" ? `Submitted ${SENT_SPAN[period].replace(/^in the last /, "in ")}` : s.label}
                </Key>
              ))}
            </span>
          }
        >
          <BidBars bids={d.bids} open={open} />
        </ChartCard>
      )}

      <div className="grid items-start gap-x-12 gap-y-10 @4xl:grid-cols-2">
        <ChartCard download={{ view: "team", card: "work" }} title="Open work by function" note={`${asOfToday}Tasks, expert questions and reviews waiting, and who holds them`} empty={d.work.length === 0 && "Nothing waiting"}>
          <WorkBars work={d.work} open={open} />
        </ChartCard>
        <ChartCard download={{ view: "team", card: "replies" }} title="Expert reply time by function" note={`Median days from sending a question to its answer. The line marks ${days(REPLY_TARGET_DAYS)}.${period !== "all" ? " Counted by the date answered." : ""}`} empty={d.replies.length === 0 && "No replies yet"}>
          <ReplyBars replies={d.replies} open={open} />
        </ChartCard>
      </div>
    </div>
  );
}

function WorkBars({ work, open }: { work: FunctionWork[]; open?: Opener }) {
  const max = Math.max(1, ...work.map((w) => w.total));
  return (
    <BarList label="Open work by function" labelWidth="14rem">
      {work.map((w) => {
        const parts = (Object.keys(KIND_WORDS) as WorkKind[]).filter((k) => w.counts[k] > 0).map((k) => count(w.counts[k], ...KIND_WORDS[k]));
        const people = w.people.length > 2 ? `${w.people.slice(0, 2).join(", ")} and ${w.people.length - 2} more` : w.people.join(", ");
        return (
          <BarRow
            key={w.fn}
            // Carried from #699: the label cuts long names, so the title holds every person, not just the two shown.
            title={w.people.length ? `${w.fn}: ${w.people.join(", ")}` : w.fn}
            label={
              <>
                <span>{w.fn}</span>
                {people && <span className="text-muted-foreground"> · {people}</span>}
              </>
            }
            max={max}
            segments={[{ value: w.total }]}
            {...opener(open, `work:${w.fn}`, w.total > 0)}
            ariaLabel={`${w.fn}: ${parts.join(", ")}. List them`}
            value={parts.join(", ")}
          />
        );
      })}
    </BarList>
  );
}

function ReplyBars({ replies, open }: { replies: FunctionReply[]; open?: Opener }) {
  const scale = Math.max(REPLY_TARGET_DAYS * 1.25, ...replies.map((r) => r.median_days)) * 1.05;
  return (
    <BarList label="Expert reply time by function" labelWidth="14rem">
      {replies.map((r) => {
        const slow = r.median_days > REPLY_TARGET_DAYS;
        return (
          <BarRow
            key={r.fn}
            title={`${r.fn} · ${count(r.answered, "answer")}`}
            label={
              <>
                <span>{r.fn}</span>
                <span className="text-muted-foreground"> · {count(r.answered, "answer")}</span>
              </>
            }
            max={scale}
            marker={REPLY_TARGET_DAYS / scale}
            segments={[{ value: r.median_days }]}
            {...opener(open, `reply:${r.fn}`, r.answered > 0)}
            ariaLabel={`${r.fn}: median ${days(r.median_days)}, ${count(r.answered, "answer")}${r.median_days > REPLY_TARGET_DAYS ? `, slower than ${days(REPLY_TARGET_DAYS)}` : ""}. List them`}
            value={
              <span className={cn("inline-flex items-center gap-1", slow && "font-semibold text-foreground")}>
                {slow && <ClockAlert aria-hidden className="size-3" />}
                {days(r.median_days)}
                {slow && <span className="sr-only">, slower than {days(REPLY_TARGET_DAYS)}</span>}
              </span>
            }
          />
        );
      })}
    </BarList>
  );
}

const BID_SERIES = [
  { key: "live", label: "Live", color: "var(--data-1)" },
  { key: "submitted", label: "Submitted", color: "var(--data-3)" },
] as const;

function BidBars({ bids, open }: { bids: BidLoad[]; open?: Opener }) {
  const max = Math.max(1, ...bids.map((b) => b.live + b.submitted_12m));
  return (
    <BarList label="Bids by analyst" labelWidth="10rem" twoUp>
      {bids.map((b) => (
        <BarRow
          key={b.name}
          label={b.name}
          max={max}
          segments={[
            { value: b.live, color: BID_SERIES[0].color },
            { value: b.submitted_12m, color: BID_SERIES[1].color },
          ]}
          {...opener(open, `bids:${b.name}`, b.live + b.submitted_12m > 0)}
          ariaLabel={`${b.name}: ${b.live} live${b.due_soon ? `, ${b.due_soon} due in 14 days` : ""}, ${b.submitted_12m} submitted. List them`}
          value={
            <>
              <span className={cn(b.live > 0 && "font-semibold text-foreground")}>{b.live} live</span>
              {b.due_soon > 0 && `, ${b.due_soon} due in 14 days`} · {b.submitted_12m} submitted
            </>
          }
        />
      ))}
    </BarList>
  );
}
