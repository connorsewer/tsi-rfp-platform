import Link from "@/components/ui/link";
import { shownNow } from "@/lib/shell/team-features-on";
import type { WinRate } from "@/lib/outcomes/outcomes";

/**
 * What leadership reads besides the RFPs themselves, on the same facts line as the
 * lifecycle counts: how bids turned out. Library health lives on the Library home and Insights
 * (it read as a stray link here).
 */
export function LeadershipFacts({ outcomes: o }: { outcomes: WinRate }) {
  const decided = o.won + o.lost;
  const insights = shownNow("/insights");
  if (decided === 0) return null;
  const words = `${o.won} won, ${o.lost} lost${o.rate === null ? "" : ` (${Math.round(o.rate * 100)}% win rate)`}`;
  if (!insights) return <>{` · ${words}`}</>;
  return (
    <>
      {" · "}
      <Link href="/insights" className="underline-offset-2 hover:text-foreground hover:underline focus-visible:focus-ring">
        {words}
      </Link>
    </>
  );
}
