import Link from "next/link";
import { fmt } from "@/components/library/labels";
import type { LibraryHealth } from "@/lib/library/load";
import type { WinRate } from "@/lib/outcomes/outcomes";

/**
 * Audit P-03. What leadership reads besides the RFPs themselves, on the same facts line as the
 * lifecycle counts: how bids turned out, and how much of the library can be used as is. The full
 * figures live on the Library home and Insights; this is one clause each.
 */
export function LeadershipFacts({ outcomes: o, library: h }: { outcomes: WinRate; library: LibraryHealth }) {
  const decided = o.won + o.lost;
  const outcomes = decided === 0 ? null : `${o.won} won, ${o.lost} lost${o.rate === null ? "" : ` (${Math.round(o.rate * 100)}% win rate)`}`;
  return (
    <>
      {outcomes && (
        <>
          {" · "}
          <Link href="/insights" className="underline-offset-2 hover:text-foreground hover:underline">
            {outcomes}
          </Link>
        </>
      )}
      {h.total > 0 && (
        <>
          {" · "}
          <Link href="/content" className="underline-offset-2 hover:text-foreground hover:underline" title={`${fmt(h.approved)} of ${fmt(h.total)} library entries approved`}>
            Library {Math.round((h.approved / h.total) * 100)}% approved
          </Link>
        </>
      )}
    </>
  );
}
