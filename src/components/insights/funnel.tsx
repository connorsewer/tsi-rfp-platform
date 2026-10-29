import { usdCompact } from "@/lib/format/money";
import Link from "next/link";
import type { Funnel } from "@/lib/insights/leadership";
import { cn } from "@/lib/utils";
import { foldPassReasons } from "@/lib/insights/panel";
import { BarList, BarRow, opener, type Opener } from "./parts";
import { passReasonLabel } from "@/lib/crm/pass-reasons";

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "None yet");

/**
 * Received, pursued, submitted, won: the same plain rows as the stage chart, each bar against
 * everything received, and each step's share of the one before it. Won is read against the
 * bids decided, since a bid still waiting to hear is neither.
 */
export function FunnelChart({ funnel: f, open }: { funnel: Funnel; open?: Opener }) {
  const top = Math.max(1, f.steps[0]?.count ?? 0);
  return (
    // A card-level container, so a half-width card drops the money before it crowds.
    <div className="@container flex flex-col gap-3">
      <BarList label="RFPs from received to won">
        {f.steps.map((s, i) => {
          const prev = f.steps[i - 1];
          // No "– of 0 decided" or "0% of pursued"; a share only when both sides have something.
          const share =
            s.key === "won"
              ? f.decided > 0
                ? `${pct(s.count, f.decided)} of ${f.decided} decided`
                : "none decided yet"
              : prev && prev.count > 0 && s.count > 0
                ? `${pct(s.count, prev.count)} of ${prev.label.toLowerCase()}`
                : null;
          // Won is drawn against the bids decided: the bar is as long as the decided bids, the ink part is the wins.
          const segments =
            s.key === "won" ? [{ value: s.count }, { value: Math.max(0, f.decided - s.count), className: "bg-data-3" }] : [{ value: s.count, className: "bg-data-2" }];
          return (
            <BarRow
              key={s.key}
              label={s.label}
              quiet={s.count === 0}
              max={top}
              segments={segments}
              {...opener(open, `funnel:${s.key}`, s.count > 0)}
              ariaLabel={s.count > 0 ? `${s.label}: ${s.count}${share ? `, ${share}` : ""}. List them` : undefined}
              value={
                // On a narrow card the share drops to a second line instead of crowding the bar.
                <span className="flex items-baseline justify-end gap-1 whitespace-nowrap">
                  <span className={cn(s.count > 0 && "font-semibold text-foreground")}>{s.count}</span>
                  {s.valued > 0 && <span className="@max-sm:hidden">· {usdCompact(s.value_usd)}</span>}
                  {share && <span className="text-tertiary @max-sm:hidden">· {share}</span>}
                </span>
              }
            />
          );
        })}
      </BarList>
      {f.awaiting.count > 0 && (
        <p className="text-meta text-pretty text-muted-foreground">
          <Link href="/rfps?view=awaiting-outcome" className="rounded-xs font-semibold text-foreground outline-none hover:underline focus-visible:focus-ring">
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
export function PassReasons({ funnel: f, open }: { funnel: Funnel; open?: Opener }) {
  const { shown, rest, unexplained } = foldPassReasons(f);
  const rows = [
    ...shown.map((r) => ({ ...r, key: `pass:${r.reason}` })),
    ...(rest.length ? [{ reason: `Other reasons (${rest.length})`, count: rest.reduce((n, r) => n + r.count, 0), title: rest.map((r) => `${passReasonLabel(r.reason)}: ${r.count}`).join("\n"), key: "pass:other" }] : []),
    ...unexplained.map((r) => ({ ...r, key: `pass:${r.reason}` })),
  ];
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="flex flex-col gap-3">
      <BarList label="Passed bids by reason" labelWidth="13rem">
        {rows.map((r) => {
          const quiet = r.reason === "No reason recorded";
          return (
            <BarRow
              key={r.reason}
              label={passReasonLabel(r.reason)}
              title={"title" in r ? r.title : passReasonLabel(r.reason)}
              quiet={quiet}
              max={max}
              segments={[{ value: r.count, className: quiet ? "bg-data-3" : undefined }]}
              {...opener(open, r.key, r.count > 0)}
              value={<span className="font-semibold text-foreground">{r.count}</span>}
            />
          );
        })}
      </BarList>
      <p className="text-meta text-muted-foreground">
        <Link href="/rfps?view=closed" className="rounded-xs text-foreground outline-none hover:underline focus-visible:focus-ring">
          Open the closed RFPs
        </Link>{" "}
        to read each decision.
      </p>
    </div>
  );
}
