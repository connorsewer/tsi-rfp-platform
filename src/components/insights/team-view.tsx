import { fmt } from "@/components/library/labels";
import { ClockAlert } from "lucide-react";
import type { FunctionReply, FunctionWork, TeamInsights, WorkKind } from "@/lib/insights/team";
import { cn } from "@/lib/utils";
import { Card, Quiet, Tile, Tiles } from "./parts";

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
    <div className="flex max-w-6xl flex-col gap-4">
      <Tiles>
        <Tile
          label="Open tasks"
          value={fmt(d.open_tasks)}
          sub={d.open_tasks === 0 ? "Nothing open" : d.overdue_tasks > 0 ? <span className="font-medium text-gov-contradicts">{d.overdue_tasks} past due</span> : "None past due"}
        />
        <Tile
          label="SME questions waiting"
          value={fmt(d.sme_waiting)}
          sub={d.oldest_wait_days === null ? "No question is waiting" : d.oldest_wait_days === 0 ? "All sent today" : `Oldest sent ${days(d.oldest_wait_days)} ago`}
        />
        <Tile
          label="SME reply time"
          value={d.reply_median_days === null ? "None yet" : String(d.reply_median_days)}
          unit={d.reply_median_days === null ? undefined : d.reply_median_days === 1 ? "day" : "days"}
          muted={d.reply_median_days === null}
          sub={d.answered ? `Median of ${count(d.answered, ["answer", "answers"])}` : "Measured once an SME answers"}
        />
        <Tile label="Reviews waiting" value={fmt(d.reviews_waiting)} sub={d.reviews_waiting ? "Open review links not yet answered" : "No review link is open"} />
      </Tiles>

      <div className="grid gap-4 lg:grid-cols-2">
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
    <ul className="flex flex-col gap-3">
      {work.map((w) => {
        const parts = (Object.keys(KIND_WORDS) as WorkKind[]).filter((k) => w.counts[k] > 0).map((k) => count(w.counts[k], KIND_WORDS[k]));
        const people = w.people.length > 2 ? `${w.people.slice(0, 2).join(", ")} and ${w.people.length - 2} more` : w.people.join(", ");
        return (
          <li key={w.fn} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[13px] font-medium">
                {w.fn}
                {people && <span className="font-normal text-muted-foreground"> · {people}</span>}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{parts.join(", ")}</span>
            </div>
            <span aria-hidden className="block h-2 rounded-r-[4px] bg-chart-3" style={{ width: `${Math.max(1.5, (w.total / max) * 100)}%` }} />
          </li>
        );
      })}
    </ul>
  );
}

function ReplyBars({ replies }: { replies: FunctionReply[] }) {
  const scale = Math.max(REPLY_TARGET_DAYS * 1.25, ...replies.map((r) => r.median_days)) * 1.05;
  const line = (REPLY_TARGET_DAYS / scale) * 100;
  return (
    <ul className="flex flex-col gap-3">
      {replies.map((r) => {
        const slow = r.median_days > REPLY_TARGET_DAYS;
        return (
          <li key={r.fn} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[13px] font-medium">
                {r.fn}
                <span className="font-normal text-muted-foreground"> · {count(r.answered, ["answer", "answers"])}</span>
              </span>
              <span className={cn("flex shrink-0 items-center gap-1 text-xs tabular-nums", slow ? "font-medium text-foreground" : "text-muted-foreground")}>
                {slow && <ClockAlert aria-hidden className="size-3" />}
                {days(r.median_days)}
                {slow && <span className="sr-only">, slower than {days(REPLY_TARGET_DAYS)}</span>}
              </span>
            </div>
            <span aria-hidden className="relative block h-2">
              <span className="absolute inset-y-0 left-0 rounded-r-[4px] bg-chart-3" style={{ width: `${Math.max(1.5, (r.median_days / scale) * 100)}%` }} />
              <span className="absolute -inset-y-1 w-px bg-foreground/60" style={{ left: `${line}%` }} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
