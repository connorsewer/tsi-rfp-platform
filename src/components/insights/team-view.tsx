import { ClockAlert } from "lucide-react";
import type { BidLoad, FunctionReply, FunctionWork, TeamInsights, WorkKind } from "@/lib/insights/team";
import { cn } from "@/lib/utils";
import { BarList, BarRow, Card, Key, Quiet, Tile, Tiles } from "./parts";

/**
 * Insights › Team. What is waiting on each function, and how fast each answers. Grouped by
 * function first and the people in it second, the way Nikki assigns work.
 */

/** Days an SME has to answer before the question reads as slow. */
export const REPLY_TARGET_DAYS = 3;

const KIND_WORDS: Record<WorkKind, [string, string]> = {
  tasks: ["task", "tasks"],
  sme: ["SME question", "SME questions"],
  reviews: ["review", "reviews"],
};

const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function TeamView({ data: d }: { data: TeamInsights }) {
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
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <ClockAlert aria-hidden className="size-3" />
                {d.overdue_tasks} past due
              </span>
            ) : (
              "None past due"
            )
          }
        />
        <Tile label="SME questions waiting" value={d.sme_waiting} href={d.sme_waiting ? "/rfps?view=awaiting-sme" : undefined} sub={d.oldest_wait_days === null ? "No question is waiting" : d.oldest_wait_days === 0 ? "All sent today" : `Oldest sent ${days(d.oldest_wait_days)} ago`} />
        <Tile
          label="SME reply time"
          value={d.reply_median_days}
          unit={d.reply_median_days === 1 ? "day" : "days"}
          sub={d.answered ? `Median of ${count(d.answered, ["answer", "answers"])}` : "Measured once an SME answers"}
        />
        <Tile label="Reviews waiting" value={d.reviews_waiting} sub={d.reviews_waiting ? "Open review links not yet answered" : "No review link is open"} />
      </Tiles>

      {d.bids.length > 0 && (
        <Card
          title="Bids by analyst"
          note="Live bids each person writes, and bids they submitted in the last 12 months"
          legend={
            <span className="flex flex-wrap items-center gap-3 text-meta text-muted-foreground">
              {BID_SERIES.map((s) => (
                <Key key={s.key} color={s.color}>
                  {s.label}
                </Key>
              ))}
            </span>
          }
        >
          <BidBars bids={d.bids} />
        </Card>
      )}

      <div className="grid gap-x-12 gap-y-10 @4xl:grid-cols-2">
        <Card title="Open work by function" note="Tasks, SME questions and reviews waiting, and who holds them">
          {d.work.length === 0 ? <Quiet>Nothing is waiting on anyone.</Quiet> : <WorkBars work={d.work} />}
        </Card>
        <Card title="SME reply time by function" note={`Median days from sending a question to its answer. The line marks ${days(REPLY_TARGET_DAYS)}.`}>
          {d.replies.length === 0 ? <Quiet>No SME has answered a question yet. Reply times appear here with the first answer.</Quiet> : <ReplyBars replies={d.replies} />}
        </Card>
      </div>
    </div>
  );
}

function WorkBars({ work }: { work: FunctionWork[] }) {
  const max = Math.max(1, ...work.map((w) => w.total));
  return (
    <BarList label="Open work by function">
      {work.map((w) => {
        const parts = (Object.keys(KIND_WORDS) as WorkKind[]).filter((k) => w.counts[k] > 0).map((k) => count(w.counts[k], KIND_WORDS[k]));
        const people = w.people.length > 2 ? `${w.people.slice(0, 2).join(", ")} and ${w.people.length - 2} more` : w.people.join(", ");
        return (
          <BarRow
            key={w.fn}
            labelWidth="14rem"
            title={people ? `${w.fn}: ${people}` : w.fn}
            label={
              <>
                <span className="font-medium">{w.fn}</span>
                {people && <span className="text-muted-foreground"> · {people}</span>}
              </>
            }
            max={max}
            segments={[{ value: w.total }]}
            value={parts.join(", ")}
          />
        );
      })}
    </BarList>
  );
}

function ReplyBars({ replies }: { replies: FunctionReply[] }) {
  const scale = Math.max(REPLY_TARGET_DAYS * 1.25, ...replies.map((r) => r.median_days)) * 1.05;
  return (
    <BarList label="SME reply time by function">
      {replies.map((r) => {
        const slow = r.median_days > REPLY_TARGET_DAYS;
        return (
          <BarRow
            key={r.fn}
            labelWidth="14rem"
            label={
              <>
                <span className="font-medium">{r.fn}</span>
                <span className="text-muted-foreground"> · {count(r.answered, ["answer", "answers"])}</span>
              </>
            }
            max={scale}
            marker={REPLY_TARGET_DAYS / scale}
            segments={[{ value: r.median_days }]}
            value={
              <span className={cn("inline-flex items-center gap-1", slow && "font-medium text-foreground")}>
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

/** IN-06: the two series the bids bars stack, named in the card's legend. */
const BID_SERIES = [
  { key: "live", label: "Live", color: "var(--data-1)" },
  { key: "submitted", label: "Submitted in 12 months", color: "var(--data-3)" },
] as const;

function BidBars({ bids }: { bids: BidLoad[] }) {
  const max = Math.max(1, ...bids.map((b) => b.live + b.submitted_12m));
  return (
    <ul aria-label="Bids by analyst" className="-mx-2 grid gap-x-12 @4xl:grid-cols-2">
      {bids.map((b) => (
        <BarRow
          key={b.name}
          labelWidth="10rem"
          label={<span className="font-medium">{b.name}</span>}
          max={max}
          segments={[
            { value: b.live, color: BID_SERIES[0].color },
            { value: b.submitted_12m, color: BID_SERIES[1].color },
          ]}
          value={
            <>
              <span className={cn(b.live > 0 && "font-medium text-foreground")}>{b.live} live</span>
              {b.due_soon > 0 && `, ${b.due_soon} due in 14 days`} · {b.submitted_12m} submitted
            </>
          }
        />
      ))}
    </ul>
  );
}
