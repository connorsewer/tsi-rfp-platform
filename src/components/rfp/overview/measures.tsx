import Link from "next/link";
import { usd } from "@/lib/format/money";
import type { Measure, SpendPart } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { Card } from "@/components/tsi/card";

/** The spend bar's segments, in data grays only (no hue, no ring). */
const SEGMENT = ["bg-fill-strong", "bg-data-2", "bg-data-3", "bg-border-strong", "bg-border"];

/** Columns by count from @xl, so the last row is never an orphan: 5 and 4 fill one row, 6 is 3+3, 3 is one row. */
const COLS = ["", "@xl:grid-cols-1", "@xl:grid-cols-2", "@xl:grid-cols-3", "@xl:grid-cols-4", "@xl:grid-cols-5"];

/**
 * D-193 section 2, D-206: the numbers people quote in a status meeting, AI spend among them, in the
 * "Where it stands" card at 28 px. No sparkline: none of these keeps a week of history yet. Each is one link over its figure and label to the list it counts, named in words
 * ("18 of 62 answers approved"), styled like the rail's rows; the figure is never blue.
 */
export function Measures({ measures: all, spend, closed, footer }: { measures: Measure[]; spend: SpendPart[]; closed: boolean; footer?: React.ReactNode }) {
  // Change 9: while the RFP is open, days left restates the header's Due; the closed tile (intake to submit) stays.
  const measures = closed ? all : all.filter((m) => m.key !== "days");
  if (!measures.length) return null;
  const total = spend.reduce((s, p) => s + p.usd, 0);
  // The bar's segments carry no words, so the biggest one is said in text.
  const top = total > 0 ? spend.reduce((a, p) => (p.usd > a.usd ? p : a)) : null;
  return (
    <Card id="ov-measures" title="Where it stands" bodyClassName="px-4 py-3">
      <ul className={cn("grid grid-cols-2 gap-x-4 gap-y-3 @max-xl:[&>li:last-child:nth-child(odd)]:col-span-2", COLS[Math.min(measures.length, 5)])}>
        {measures.map((raw) => {
          // "Expert question open": the count's label stays short; "open" leads the line beneath it, and "oldest 25 days" reads "25 days old" so the line fits one row in a fifth of the card.
          const m = raw.key === "experts" && raw.label.endsWith(" open") ? { ...raw, label: raw.label.slice(0, -5), sub: ["open", raw.sub?.replace(/^oldest (.+)$/, "$1 old")].filter(Boolean).join(" · ") } : raw;
          return (
          <li key={m.key} className="min-w-0">
            <Link
              href={m.href}
              aria-label={m.aria}
              className="-mx-2 flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-1.5 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring"
            >
              <span className="text-figure font-semibold whitespace-nowrap text-foreground tabular-nums">
                {m.figure}
                {m.of && <span className="ml-1 text-body font-normal tracking-normal text-tertiary">{m.of}</span>}
              </span>
              <span className="text-meta text-muted-foreground text-pretty">{m.label}</span>
              {m.sub && <span className="text-meta text-tertiary tabular-nums text-pretty">{m.sub}</span>}
              {m.key === "spend" && total > 0 && (
                <span aria-hidden className="mt-1 flex h-1 max-w-36 gap-px overflow-hidden rounded-bar">
                  {spend.map((p, i) => (
                    <span key={p.stage} className={cn("h-full", SEGMENT[i % SEGMENT.length])} style={{ width: `${(p.usd / total) * 100}%` }} />
                  ))}
                </span>
              )}
              {m.key === "spend" && top && <span className="text-meta text-tertiary tabular-nums text-pretty">{spend.length === 1 ? `All in ${top.stage}` : `Most in ${top.stage}, ${usd(top.usd)}`}</span>}
            </Link>
            {m.key === "spend" && total > 0 && <span className="sr-only">By stage: {spend.map((p) => `${p.stage} ${usd(p.usd)}`).join(", ")}</span>}
          </li>
          );
        })}
      </ul>
      {footer && <div className="mt-3 border-t border-divider pt-3">{footer}</div>}
    </Card>
  );
}
