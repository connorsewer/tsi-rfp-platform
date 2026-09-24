import Link from "next/link";
import { fmt, topicLabel } from "@/components/library/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import type { GapGroup } from "@/lib/insights/gaps";
import type { LibraryInsights, MonthDue, TopicTrust, UsedAnswer } from "@/lib/insights/library";
import { cn } from "@/lib/utils";
import { Card, Key, Quiet, Tile, Tiles } from "./parts";

/**
 * Insights › Library. How much of the library can be used as is, by topic; what comes due for
 * review; which answers carry the work. Colors are the trust colors the library already uses.
 */

/** The three trust groups a bar shows. Stale and set-aside items are left out of the bar and named in its label. */
const SEGMENTS = [
  { key: "approved", label: "Approved", color: "var(--gov-supports)" },
  { key: "review", label: "In review", color: "var(--gov-unverified)" },
  { key: "unreviewed", label: "Not reviewed", color: "var(--chart-5)" },
] as const;

const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

export function LibraryView({ data: d }: { data: LibraryInsights }) {
  const h = d.health;
  const unowned = h.total - h.owned;
  const dueSoon = d.due.slice(1, 2).reduce((a, m) => a + m.count, 0);

  return (
    <div className="flex max-w-6xl flex-col gap-4">
      <Tiles>
        <Tile label="Library items" value={fmt(h.total)} href="/content" sub={h.lastImportAt ? `Last import ${new Date(h.lastImportAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "Nothing imported yet"} />
        <Tile
          label="Approved"
          value={h.total ? `${pct(h.approved, h.total)}%` : "None yet"}
          muted={!h.total}
          href={h.total ? "/content?trust=approved_trusted,approved_with_conditions" : undefined}
          sub={h.total ? `${fmt(h.approved)} of ${fmt(h.total)} items can be used as is` : "Items are approved in Review"}
        />
        <Tile
          label="Review overdue"
          value={h.withReviewDates ? fmt(d.overdue) : "Not set"}
          muted={!h.withReviewDates}
          href={h.withReviewDates ? "/content?queue=expiring" : undefined}
          sub={
            !h.withReviewDates ? (
              "No item has a review date yet"
            ) : d.overdue > 0 ? (
              <span className="font-medium text-gov-contradicts">Approved answers past their review date</span>
            ) : (
              `${plural(dueSoon, "item")} due this month`
            )
          }
        />
        <Tile
          label="No owner"
          value={fmt(unowned)}
          href={h.suggestedOwners ? "/content/owners" : undefined}
          sub={h.suggestedOwners ? `${fmt(h.suggestedOwners)} suggested from the SME map` : unowned ? "Items nobody keeps current" : h.total ? "Every item has an owner" : "Owners are set on each item"}
        />
      </Tiles>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Trust by topic"
          note="Usable items per topic. Stale and set-aside items are left out."
          legend={
            d.topics.length > 0 && (
              <span className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                {SEGMENTS.map((s) => (
                  <Key key={s.key} color={s.color}>
                    {s.label}
                  </Key>
                ))}
              </span>
            )
          }
        >
          {d.topics.length === 0 ? <Quiet>The library is empty. Items arrive through the library Inbox.</Quiet> : <TopicBars topics={d.topics} />}
        </Card>
        <Card title="Reviews coming due" note="Approved items by the month their review date falls in">
          {h.withReviewDates === 0 ? (
            <Quiet>No approved item has a review date yet. Set one when an item is approved and it will show here the month before it lapses.</Quiet>
          ) : (
            <DueColumns months={d.due} />
          )}
        </Card>
      </div>

      <Card title="Most used answers" note="How often each item has gone into a response, and how those bids turned out">
        {d.most_used.length === 0 ? <Quiet>No library item has been used in a response yet.</Quiet> : <UsedTable rows={d.most_used} />}
      </Card>

      {d.gaps.length > 0 && (
        <Card title="Questions the library couldn't answer" note="Drafting found no usable source, or a reviewer sent the answer back for one. Once approved, the answer waits in the Inbox.">
          <GapList groups={d.gaps} />
        </Card>
      )}
    </div>
  );
}

function TopicBars({ topics }: { topics: TopicTrust[] }) {
  const max = Math.max(1, ...topics.map((t) => t.total - t.counts.retired));
  return (
    <ul className="-mx-2 flex flex-col">
      {topics.map((t) => {
        const name = t.topic === "_other" ? "Other topics" : topicLabel(t.topic);
        const live = t.total - t.counts.retired;
        const summary = `${name}: ${SEGMENTS.map((s) => `${fmt(t.counts[s.key])} ${s.label.toLowerCase()}`).join(", ")}${t.counts.retired ? `, ${fmt(t.counts.retired)} stale or set aside` : ""}`;
        const row = (
          <>
            <span className="w-28 shrink-0 truncate text-[13px] sm:w-32">{name}</span>
            <span aria-hidden className="flex h-4 min-w-0 flex-1 items-center">
              <span className="flex h-full gap-[2px]" style={{ width: `${(live / max) * 100}%` }}>
                {SEGMENTS.map((s, i) => {
                  const n = t.counts[s.key];
                  if (!n) return null;
                  const last = SEGMENTS.slice(i + 1).every((x) => !t.counts[x.key]);
                  return <span key={s.key} className={cn("h-full min-w-[2px]", last && "rounded-r-[4px]")} style={{ flexGrow: n, background: s.color }} />;
                })}
              </span>
            </span>
            <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:w-28">
              {fmt(t.counts.approved)} of {fmt(live)}
              <span className="max-sm:hidden"> approved</span>
            </span>
          </>
        );
        const cls = "flex items-center gap-3 rounded-sm px-2 py-1.5";
        return (
          <li key={t.topic} title={summary}>
            {t.topic === "_other" ? (
              <div className={cls} role="img" aria-label={summary}>
                {row}
              </div>
            ) : (
              <Link
                href={`/content?topic=${encodeURIComponent(t.topic)}`}
                aria-label={summary}
                className={cn(cls, "outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus")}
              >
                {row}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function DueColumns({ months }: { months: MonthDue[] }) {
  const max = Math.max(1, ...months.map((m) => m.count));
  return (
    <div role="img" aria-label={`Reviews coming due: ${months.map((m) => `${m.label} ${m.count}`).join(", ")}`} className="grid grid-cols-7 gap-x-2">
      {months.map((m) => {
        const hot = m.overdue && m.count > 0;
        return (
          <div key={m.label} className="group flex min-w-0 flex-col items-center" title={`${m.label}: ${plural(m.count, "item")}`}>
            <div className="flex h-40 w-full flex-col items-center justify-end gap-1 rounded-t-sm border-b border-border-strong group-hover:bg-surface-hover">
              <span className={cn("text-xs tabular-nums", hot ? "font-medium text-gov-contradicts" : "text-muted-foreground")}>{fmt(m.count)}</span>
              {m.count > 0 && <span className="w-3/5 max-w-10 rounded-t-[4px]" style={{ height: `${Math.max(3, (m.count / max) * 80)}%`, background: m.overdue ? "var(--gov-contradicts)" : "var(--chart-3)" }} />}
            </div>
            <span className={cn("pt-1.5 text-xs", hot ? "font-medium text-gov-contradicts" : "text-muted-foreground")}>{m.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function UsedTable({ rows }: { rows: UsedAnswer[] }) {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="w-full min-w-[640px] table-fixed text-[13px]">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="w-[44%] px-4 py-1.5 font-medium">Answer</th>
            <th className="w-[18%] px-4 py-1.5 font-medium">Trust</th>
            <th className="w-[14%] px-4 py-1.5 text-right font-medium">Times used</th>
            <th className="w-[24%] px-4 py-1.5 font-medium">Bid outcomes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const e = encode("trust", r.trust_status);
            const decided = r.signal.won + r.signal.lost;
            return (
              <tr key={r.content_item_id} className="border-b border-border last:border-0 hover:bg-surface-hover">
                <td className="px-4 py-2">
                  <Link href={`/content/${r.content_item_id}`} className="block truncate font-medium outline-none hover:underline focus-visible:underline" title={r.title}>
                    {r.title}
                  </Link>
                  {r.topic && <span className="block truncate text-xs text-muted-foreground">{topicLabel(r.topic)}</span>}
                </td>
                <td className="px-4 py-2">
                  <GovernanceChip family={e.family} label={e.label} icon={e.icon} />
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{fmt(r.usage_count)}</td>
                <td className="px-4 py-2 text-xs text-muted-foreground tabular-nums">{decided ? `${r.signal.won} won, ${r.signal.lost} lost` : "No outcome yet"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GapList({ groups }: { groups: GapGroup[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {groups.map((g) => (
        <li key={g.domain ?? "none"} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:gap-4">
          <div className="shrink-0 sm:w-44">
            <p className="text-[13px] font-medium">{g.domain ? topicLabel(g.domain) : "No subject area"}</p>
            <p className="text-xs text-muted-foreground">
              {plural(g.count, "question")}
              {g.domain && (g.covered_by ? ` · ${g.covered_by}` : " · nobody covers it")}
            </p>
          </div>
          <ul className="flex min-w-0 flex-1 flex-col gap-1">
            {g.questions.map((q) => (
              <li key={q.requirement_id} className="min-w-0 text-[13px]">
                <Link href={`/rfps/${q.rfp_id}/drafting?requirement=${q.requirement_id}`} className="line-clamp-2 text-pretty hover:underline" title={`${q.label}, ${q.rfp_name}`}>
                  {q.text}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {q.label}, {q.rfp_name}
                  {q.why === "sent_back" ? " · sent back for a source" : ""}
                </span>
              </li>
            ))}
            {g.count > g.questions.length && <li className="text-xs text-muted-foreground">and {fmt(g.count - g.questions.length)} more</li>}
          </ul>
        </li>
      ))}
    </ul>
  );
}
