import { usdCompact } from "@/lib/format/money";
import Link from "next/link";
import type { Funnel } from "@/lib/insights/leadership";
import { cn } from "@/lib/utils";

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "–");

/**
 * Received, pursued, submitted, won: the same plain rows as the stage chart, each bar against
 * everything received, and each step's share of the one before it. Won is read against the
 * bids decided, since a bid still waiting to hear is neither.
 */
export function FunnelChart({ funnel: f }: { funnel: Funnel }) {
  const top = Math.max(1, f.steps[0]?.count ?? 0);
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="RFPs from received to won" className="-mx-2 flex flex-col">
        {f.steps.map((s, i) => {
          const prev = f.steps[i - 1];
          // Audit 2 IN-02: no "– of 0 decided" or "0% of pursued"; a share only when both sides have something.
          const share =
            s.key === "won"
              ? f.decided > 0
                ? `${pct(s.count, f.decided)} of ${f.decided} decided`
                : "none decided yet"
              : prev && prev.count > 0 && s.count > 0
                ? `${pct(s.count, prev.count)} of ${prev.label.toLowerCase()}`
                : null;
          return (
            <li key={s.key} className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)_auto] items-center gap-3 rounded-xs px-2 py-1.5">
              <span className={cn("truncate text-table", s.count === 0 && "text-muted-foreground")}>{s.label}</span>
              <span aria-hidden className="h-2 min-w-0">
                {s.count > 0 && <span className={cn("block h-full rounded-r-bar", s.key === "won" ? "bg-data-1" : "bg-data-3")} style={{ width: `${(s.count / top) * 100}%` }} />}
              </span>
              <span className="min-w-12 text-right text-meta text-muted-foreground tabular-nums">
                <span className={cn(s.count > 0 && "font-medium text-foreground")}>{s.count}</span>
                {share && <span> · {share}</span>}
                {s.valued > 0 && <span className="hidden @xl:inline"> · {usdCompact(s.value_usd)}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {f.awaiting.count > 0 && (
        <p className="text-meta text-pretty text-muted-foreground">
          <Link href="/rfps?view=awaiting-outcome" className="rounded-xs font-medium text-foreground outline-none hover:underline focus-visible:focus-ring">
            {f.awaiting.count} submitted {f.awaiting.count === 1 ? "bid has" : "bids have"} no outcome yet
          </Link>
          {f.awaiting.over_90_days > 0 && `, ${f.awaiting.over_90_days} of them due more than 90 days ago`}
          {f.awaiting.value_usd > 0 && ` · ${usdCompact(f.awaiting.value_usd)} in contract value`}.
        </p>
      )}
    </div>
  );
}

/** Passed bids by the reason given, largest first; the unexplained ones last. */
export function PassReasons({ funnel: f }: { funnel: Funnel }) {
  const max = Math.max(1, ...f.pass_reasons.map((r) => r.count));
  return (
    <ul aria-label="Passed bids by reason" className="-mx-2 flex flex-col">
      {f.pass_reasons.map((r) => {
        const quiet = r.reason === "No reason recorded";
        return (
          <li key={r.reason} className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] items-center gap-3 rounded-xs px-2 py-1.5">
            <span className={cn("truncate text-table", quiet && "text-muted-foreground")} title={r.reason}>
              {r.reason}
            </span>
            <span aria-hidden className="h-2 min-w-0">
              <span className={cn("block h-full rounded-r-bar", quiet ? "bg-data-3" : "bg-data-1")} style={{ width: `${(r.count / max) * 100}%` }} />
            </span>
            <span className="min-w-8 text-right text-meta font-medium tabular-nums">{r.count}</span>
          </li>
        );
      })}
    </ul>
  );
}
