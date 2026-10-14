import Link from "next/link";
import { usd } from "@/lib/format/money";
import type { Measure, SpendPart } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";

/** The spend bar's segments, in data grays only (design audit note: no hue, no ring). */
const SEGMENT = ["bg-fill-strong", "bg-data-2", "bg-data-3", "bg-border-strong", "bg-border"];

/**
 * D-193 section 2: the six numbers people quote in a status meeting, AI spend among them, in one row
 * with no cards. C6: each is one link over its figure and label to the list it counts, named in words
 * ("18 of 62 answers approved"), styled like the rail's rows; the figure is never blue.
 */
export function Measures({ measures: all, spend, closed }: { measures: Measure[]; spend: SpendPart[]; closed: boolean }) {
  // Change 9: while the RFP is open, days left restates the header's Due; the closed tile (intake to submit) stays.
  const measures = closed ? all : all.filter((m) => m.key !== "days");
  if (!measures.length) return null;
  const total = spend.reduce((s, p) => s + p.usd, 0);
  return (
    <section aria-label="Measures">
      <ul className="grid grid-cols-2 gap-x-4 gap-y-3 @2xl:grid-cols-3 @5xl:grid-cols-6">
        {measures.map((m) => (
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
              <span className="truncate text-meta text-muted-foreground">{m.label}</span>
              {m.sub && <span className="truncate text-meta text-tertiary tabular-nums">{m.sub}</span>}
              {m.key === "spend" && total > 0 && (
                <span aria-hidden className="mt-1 flex h-1 max-w-36 gap-px overflow-hidden rounded-bar">
                  {spend.map((p, i) => (
                    <span key={p.stage} className={cn("h-full", SEGMENT[i % SEGMENT.length])} style={{ width: `${(p.usd / total) * 100}%` }} />
                  ))}
                </span>
              )}
            </Link>
            {m.key === "spend" && total > 0 && <span className="sr-only">By stage: {spend.map((p) => `${p.stage} ${usd(p.usd)}`).join(", ")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
