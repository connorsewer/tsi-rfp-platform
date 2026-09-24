import { usdCompact } from "@/lib/format/money";
import Link from "next/link";
import type { Funnel } from "@/lib/insights/leadership";
import { cn } from "@/lib/utils";
import { BarList, BarRow } from "./parts";

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "–");

/**
 * Received, pursued, submitted, won: the same plain rows as the stage chart, each bar against
 * everything received, and each step's share of the one before it. Won is read against the
 * bids decided, since a bid still waiting to hear is neither.
 */
export function FunnelChart({ funnel: f }: { funnel: Funnel }) {
  const top = Math.max(1, f.steps[0]?.count ?? 0);
  return (
    // IN-03: a card-level container, so a half-width card drops the money before it crowds.
    <div className="@container flex flex-col gap-3">
      <BarList label="RFPs from received to won">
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
          // IN-03: Won is drawn against the bids decided: the bar is as long as the decided bids, the ink part is the wins.
          const segments =
            s.key === "won" ? [{ value: s.count }, { value: Math.max(0, f.decided - s.count), className: "bg-data-3" }] : [{ value: s.count, className: "bg-data-2" }];
          return (
            <BarRow
              key={s.key}
              label={s.label}
              labelWidth="6rem"
              quiet={s.count === 0}
              max={top}
              segments={segments}
              value={
                // IN-03: on a narrow card the share drops to a second line instead of crowding the bar.
                <span className="flex flex-col items-end leading-tight @md:flex-row @md:gap-1">
                  <span>
                    <span className={cn(s.count > 0 && "font-semibold text-foreground")}>{s.count}</span>
                    {s.valued > 0 && <span className="@max-md:hidden"> · {usdCompact(s.value_usd)}</span>}
                  </span>
                  {share && (
                    <span className="@max-md:text-tertiary">
                      <span className="@max-md:hidden">· </span>
                      {share}
                    </span>
                  )}
                </span>
              }
            />
          );
        })}
      </BarList>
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

/** IN-04: past this many reasons the rest fold into "Other". */
const REASONS_SHOWN = 6;

/** Passed bids by the reason given, largest first; the unexplained ones last. */
export function PassReasons({ funnel: f }: { funnel: Funnel }) {
  const unexplained = f.pass_reasons.filter((r) => r.reason === "No reason recorded");
  const given = f.pass_reasons.filter((r) => r.reason !== "No reason recorded");
  const shown = given.slice(0, REASONS_SHOWN);
  const rest = given.slice(REASONS_SHOWN);
  const rows = [...shown, ...(rest.length ? [{ reason: `Other reasons (${rest.length})`, count: rest.reduce((n, r) => n + r.count, 0), title: rest.map((r) => `${r.reason}: ${r.count}`).join("\n") }] : []), ...unexplained];
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="flex flex-col gap-3">
      <BarList label="Passed bids by reason">
        {rows.map((r) => {
          const quiet = r.reason === "No reason recorded";
          return (
            <BarRow
              key={r.reason}
              label={r.reason}
              title={"title" in r ? r.title : r.reason}
              labelWidth="13rem"
              quiet={quiet}
              max={max}
              segments={[{ value: r.count, className: quiet ? "bg-data-3" : undefined }]}
              value={<span className="font-semibold text-foreground">{r.count}</span>}
            />
          );
        })}
      </BarList>
      <p className="text-meta text-muted-foreground">
        <Link href="/rfps?view=closed" className="rounded-xs font-medium text-foreground outline-none hover:underline focus-visible:focus-ring">
          Open the closed RFPs
        </Link>{" "}
        to read each decision.
      </p>
    </div>
  );
}
