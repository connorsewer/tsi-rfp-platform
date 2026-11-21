import { libraryProgress, reviewCount, type LibraryReviewProgress } from "@/lib/library/progress";
import { monthDay } from "@/lib/format/date";
import { countGrouped } from "@/lib/format/count";
import { ClockAlert } from "lucide-react";
import Link from "@/components/ui/link";
import { fmt, topicLabel } from "@/components/library/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { GapGroup } from "@/lib/insights/gaps";
import type { LibraryInsights, MonthDue, TopicTrust, UsedAnswer } from "@/lib/insights/library";
import { cn } from "@/lib/utils";
import { BarList, BarRow, ChartCard, Key, Tile, Tiles } from "./parts";

/**
 * Insights › Library. How much of the library can be used as is, by topic; what comes due for
 * review; which answers carry the work. Colors are the trust colors the library already uses.
 */

/** The three trust groups a bar shows. Stale and set-aside items are left out of the bar and named in its label. */
const SEGMENTS = [
  { key: "approved", label: "Approved", color: "var(--gov-supports)" },
  { key: "review", label: "In review", color: "var(--gov-unverified)" },
  { key: "unreviewed", label: "Unreviewed", color: "var(--data-3)" },
] as const;

/**
 * The Library entries tile's line, in the words and numbers Today and Library › To review use (`libraryReviewProgress`):
 * "reviewed" is the top-100 pass, so it is named as that, beside the To review queue.
 */
export function entriesLine(p: LibraryReviewProgress): string {
  return `${p.top.reviewed.toLocaleString("en-US")} of the top ${p.top.size.toLocaleString("en-US")} reviewed · ${reviewCount(p.toReview, "toReview")}`;
}

/** With no review dates, the tile says so, and names the stale entries (past their valid-through date) that To review already holds. */
export function noReviewDatesLine(p: Pick<LibraryReviewProgress, "stale">): string {
  return `No approved entry has a review date yet${p.stale ? ` · ${reviewCount(p.stale, "stale")}, in To review` : ""}`;
}

export function LibraryView({ data: d, progress: p }: { data: LibraryInsights; progress: LibraryReviewProgress }) {
  const h = d.health;
  const progress = libraryProgress(h);
  const unowned = h.total - h.owned;
  const dueSoon = d.due.slice(1, 2).reduce((a, m) => a + m.count, 0);

  return (
    <div className="flex flex-col gap-10">
      <Tiles>
        {/* B6: the review progress, in the numbers Today and To review show: "1 of the top 78 reviewed · 76 to review". */}
        <Tile
          label="Library entries"
          value={h.total}
          href="/content"
          sub={h.total ? entriesLine(p) : h.lastImportAt ? `Last import ${monthDay(h.lastImportAt)}` : "Nothing imported yet"}
        />
        <Tile
          label="Approved"
          value={progress.total ? p.approved / progress.total : null}
          format={{ style: "percent", maximumFractionDigits: 0 }}
          href={h.total ? "/content?trust=approved_trusted,approved_with_conditions" : undefined}
          sub={h.total ? `${fmt(p.approved)} of ${fmt(progress.total)} can be used without changes` : "Items are approved in Review"}
        />
        <Tile
          label="Review overdue"
          value={d.with_due ? d.overdue : null}
          href={d.with_due ? "/content?queue=expiring" : undefined}
          sub={
            !d.with_due ? (
              noReviewDatesLine(p)
            ) : d.overdue > 0 ? (
              <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                <ClockAlert aria-hidden className="size-3" />
                Approved answers past their review date
              </span>
            ) : (
              `${countGrouped(dueSoon, "entry", "entries")} due this month`
            )
          }
        />
        <Tile
          label="No owner"
          value={unowned}
          href={h.suggestedOwners ? "/content/owners" : undefined}
          sub={h.suggestedOwners ? `${fmt(h.suggestedOwners)} suggested from the expert map` : unowned ? "Entries nobody keeps current" : h.total ? "Every entry has an owner" : "Owners are set on each item"}
        />
      </Tiles>

      <div className="grid items-start gap-x-12 gap-y-10 @4xl:grid-cols-2">
        <ChartCard
          download={{ view: "library", card: "topics" }}
          title="Trust by topic"
          note="Usable entries per topic. Stale and set-aside entries are left out."
          empty={d.topics.length === 0 && "The library is empty"}
          legend={
            d.topics.length > 0 && (
              <span className="flex flex-wrap items-center gap-3 text-meta text-muted-foreground">
                {SEGMENTS.map((s) => (
                  <Key key={s.key} color={s.color}>
                    {s.label}
                  </Key>
                ))}
              </span>
            )
          }
        >
          <TopicBars topics={d.topics} />
        </ChartCard>
        <ChartCard download={{ view: "library", card: "reviews-due" }} title="Reviews coming due" note="Approved entries by the month their review date falls in" empty={d.with_due === 0 && "No review dates yet"}>
          <DueColumns months={d.due} />
        </ChartCard>
      </div>

      <ChartCard download={{ view: "library", card: "most-used" }} title="Most used answers" note="How often each entry has gone out, in Responsive and in bids sent since, and how those bids turned out" table empty={d.most_used.length === 0 && "None used yet"}>
        <UsedTable rows={d.most_used} />
      </ChartCard>

      {d.gaps.length > 0 && (
        <ChartCard download={{ view: "library", card: "gaps" }} title="Questions the library could not answer" note="Drafting found no usable source, or a reviewer sent the answer back for one. Once approved, the answer waits under Library › From RFPs.">
          <GapList groups={d.gaps} />
        </ChartCard>
      )}
    </div>
  );
}

function TopicBars({ topics }: { topics: TopicTrust[] }) {
  const max = Math.max(1, ...topics.map((t) => t.total - t.counts.retired));
  return (
    <BarList label="Trust by topic">
      {topics.map((t) => {
        const name = t.topic === "_other" ? "Other topics" : topicLabel(t.topic);
        const live = t.total - t.counts.retired;
        const summary = `${name}: ${SEGMENTS.map((s) => `${fmt(t.counts[s.key])} ${s.label.toLowerCase()}`).join(", ")}${t.counts.retired ? `, ${fmt(t.counts.retired)} stale or set aside` : ""}`;
        return (
          <BarRow
            key={t.topic}
            label={name}
            max={max}
            segments={SEGMENTS.map((s) => ({ value: t.counts[s.key], color: s.color }))}
            href={t.topic === "_other" ? undefined : `/content?topic=${encodeURIComponent(t.topic)}`}
            ariaLabel={summary}
            title={summary}
            value={
              <>
                {fmt(t.counts.approved)} of {fmt(live)}
                <span className="@max-xl:hidden"> approved</span>
                {/* Green and amber are close for color-blind readers, so in review is printed too. */}
                {t.counts.review > 0 && <span className="@max-xl:hidden"> · {fmt(t.counts.review)} in review</span>}
              </>
            }
          />
        );
      })}
    </BarList>
  );
}

/**
 * Approved items by the month their review lapses. A real list, each month's count said in
 * words, and a lapsed month marked by an icon and the word "overdue", not by color alone.
 */
function DueColumns({ months }: { months: MonthDue[] }) {
  const max = Math.max(1, ...months.map((m) => m.count));
  return (
    <ol aria-label="Reviews coming due by month" className="grid grid-cols-7 gap-x-2">
      {months.map((m) => {
        const hot = m.overdue && m.count > 0;
        return (
          <li key={m.label} className="flex min-w-0 flex-col items-center">
            <span aria-hidden className="flex h-40 w-full flex-col items-center justify-end gap-1 border-b border-border-strong">
              <span className={cn("text-meta tabular-nums", hot ? "font-semibold text-foreground" : "text-muted-foreground")}>{fmt(m.count)}</span>
              {m.count > 0 && <span className="w-3/5 max-w-6 rounded-t-bar" style={{ height: `${Math.max(3, (m.count / max) * 80)}%`, background: m.overdue ? "var(--data-2)" : "var(--data-1)" }} />}
            </span>
            <span className={cn("flex items-center gap-1 pt-1.5 text-meta", hot ? "text-foreground" : "text-muted-foreground")}>
              {hot && <ClockAlert aria-hidden className="size-3" />}
              {m.label}
            </span>
            {hot && <span className="text-meta text-muted-foreground">overdue</span>}
            <span className="sr-only">
              : {countGrouped(m.count, "entry", "entries")}
              {hot ? ", overdue" : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function UsedTable({ rows }: { rows: UsedAnswer[] }) {
  return (
    <Table fixed inset="card" frameClassName="border-t border-divider" aria-label="Most used answers">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[44%]">Answer</TableHead>
          <TableHead hide="xl" className="w-[18%]">
            Trust
          </TableHead>
          <TableHead numeric className="w-[16%]">
            Times used
          </TableHead>
          <TableHead hide="2xl" className="w-[22%]">
            Bid outcomes
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const e = encode("trust", r.trust_status);
          const decided = r.signal.won + r.signal.lost;
          return (
            <TableRow key={r.content_item_id}>
              <TableCell className="max-w-0">
                <Link href={`/content/${r.content_item_id}`} className="block truncate rounded-xs outline-none hover:underline focus-visible:focus-ring" title={r.title}>
                  {r.title}
                </Link>
                {r.topic && <span className="block truncate text-meta text-muted-foreground">{topicLabel(r.topic)}</span>}
              </TableCell>
              <TableCell hide="xl">
                {/* Exceptions only: "not reviewed" is the norm for an imported library, so it stays quiet text. */}
                {r.trust_status === "imported_unreviewed" ? <span className="text-meta text-muted-foreground">Unreviewed</span> : <GovernanceChip family={e.family} label={e.label} icon={e.icon} />}
              </TableCell>
              <TableCell numeric>{fmt(r.usage_count)}</TableCell>
              <TableCell hide="2xl" className="text-meta text-muted-foreground">
                {decided ? `${r.signal.won} won, ${r.signal.lost} lost` : "No outcome yet"}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function GapList({ groups }: { groups: GapGroup[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {groups.map((g) => (
        <li key={g.domain ?? "none"} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 @xl:flex-row @xl:gap-4">
          <div className="shrink-0 @xl:w-44">
            <p className="text-table font-semibold">{g.domain ? topicLabel(g.domain) : "No subject area"}</p>
            <p className="text-meta text-muted-foreground">
              {countGrouped(g.count, "question")}
              {g.domain && (g.covered_by ? ` · ${g.covered_by}` : " · nobody covers it")}
            </p>
          </div>
          <ul className="flex min-w-0 flex-1 flex-col gap-1">
            {g.questions.map((q) => (
              <li key={q.requirement_id} className="min-w-0 text-table">
                <Link href={`/rfps/${q.rfp_id}/drafting?requirement=${q.requirement_id}`} className="line-clamp-2 text-pretty hover:underline focus-visible:focus-ring" title={`${q.label}, ${q.rfp_name}`}>
                  {q.text}
                </Link>
                <span className="text-meta text-muted-foreground">
                  {q.label}, {q.rfp_name}
                  {q.why === "sent_back" ? " · sent back for a source" : q.why === "not_in_library" ? " · found before drafting" : ""}
                </span>
              </li>
            ))}
            {g.count > g.questions.length && <li className="text-meta text-muted-foreground">and {fmt(g.count - g.questions.length)} more</li>}
          </ul>
        </li>
      ))}
    </ul>
  );
}
