import Link from "next/link";
import type { WinRate } from "@/lib/outcomes/outcomes";

/**
 * Audit P-03. What leadership reads besides the RFPs themselves, on the same facts line as the
 * lifecycle counts: how bids turned out. Library health lives on the Library home and Insights
 * (audit SH-26: it read as a stray link here).
 */
export function LeadershipFacts({ outcomes: o }: { outcomes: WinRate }) {
  const decided = o.won + o.lost;
  if (decided === 0) return null;
  return (
    <>
      {" · "}
      <Link href="/insights" className="underline-offset-2 hover:text-foreground hover:underline focus-visible:focus-ring">
        {o.won} won, {o.lost} lost{o.rate === null ? "" : ` (${Math.round(o.rate * 100)}% win rate)`}
      </Link>
    </>
  );
}
