import type { WinRate } from "@/lib/outcomes/outcomes";

/** Post-mortem results across the portfolio, on one line under library health. */
export function WinRateLine({ result: r }: { result: WinRate }) {
  const decided = r.won + r.lost;
  return (
    <section aria-label="Outcomes" className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-surface px-3 py-2 text-[13px]">
      <span className="font-medium">Outcomes</span>
      <span className="text-muted-foreground tabular-nums">
        {decided === 0 && r.other === 0
          ? "No outcome recorded yet. Win rate starts with the first award."
          : `${r.won} won · ${r.lost} lost${r.other ? ` · ${r.other} withdrawn, cancelled or no decision` : ""}${r.rate === null ? "" : ` · ${Math.round(r.rate * 100)}% win rate`} · ${r.debriefed} debriefed`}
      </span>
    </section>
  );
}
