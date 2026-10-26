import Link from "next/link";
import { count } from "@/lib/format/count";
import type { Measure } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { Section } from "@/components/tsi/section";

/** Columns by count from @xl, so the last row is never an orphan: 4 fill one row, 3 is one row. */
const COLS = ["", "@xl:grid-cols-1", "@xl:grid-cols-2", "@xl:grid-cols-3", "@xl:grid-cols-4", "@xl:grid-cols-5"];

/**
 * D-193 section 2, PR 4: the numbers people quote in a status meeting, as a bare section (DESIGN.md rule 4). The
 * answers' progress leads it as one bar in ink (approved, then drafted, then the rest), and the counts sit under it at
 * `figure-sm`, a step under the page's lead so the lead still wins a squint. Each count is one link over its figure
 * and label to the list it counts, named in words ("18 of 62 answers approved"); the figure is never blue. On a phone
 * each count is a row: its label, then the figure at the end. AI spend is a property now, in the well.
 */
export function Measures({
  measures: all,
  closed,
  progress,
  caption,
  footer,
}: {
  measures: Measure[];
  closed: boolean;
  /** The answers' progress, from the run: what the bar draws. */
  progress: { approved: number; drafted: number; total: number } | null;
  /** The heading's quiet fact: "Draft, day 34". */
  caption?: string | null;
  footer?: React.ReactNode;
}) {
  // Change 9: while the RFP is open, days left restates the header's deadline; the closed tile (intake to submit) stays.
  const measures = all.filter((m) => m.key !== "spend" && (closed || m.key !== "days"));
  if (!measures.length) return null;
  return (
    <Section id="ov-measures" title={closed ? "Where it ended" : "Where it stands"} meta={caption}>
      {progress && progress.total > 0 && <ProgressBar {...progress} />}
      <ul className={cn("grid grid-cols-1 @max-xl:divide-y @max-xl:divide-divider @xl:gap-x-6 @xl:gap-y-3", COLS[Math.min(measures.length, 5)])}>
        {measures.map((raw) => {
          // "Expert question open": the label stays short; "open" leads the line beneath it, and "oldest 25 days" reads "25 days old".
          const m = raw.key === "experts" && raw.label.endsWith(" open") ? { ...raw, label: raw.label.slice(0, -5), sub: ["open", raw.sub?.replace(/^oldest (.+)$/, "$1 old")].filter(Boolean).join(" · ") } : raw;
          return (
            <li key={m.key} className="min-w-0">
              <Link
                href={m.href}
                aria-label={m.aria}
                className="-mx-2 flex min-w-0 rounded-sm px-2 py-1.5 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring @max-xl:min-h-11 @max-xl:items-center @max-xl:justify-between @max-xl:gap-3 @xl:flex-col @xl:gap-0.5"
              >
                <span className="text-figure-sm font-semibold whitespace-nowrap text-foreground tabular-nums @max-xl:order-2 @max-xl:text-body">
                  {m.figure}
                  {m.of && <span className="ml-1 text-body font-normal tracking-normal text-tertiary">{m.of}</span>}
                </span>
                <span className="flex min-w-0 flex-col @max-xl:order-1">
                  <span className="text-meta text-pretty text-muted-foreground @max-xl:text-body @max-xl:text-foreground">{m.label}</span>
                  {m.sub && <span className="text-meta text-pretty text-tertiary tabular-nums">{m.sub}</span>}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {footer}
    </Section>
  );
}

/** The answers in one ink bar: approved solid, drafted a step lighter, the rest the track. Said in words for assistive tech. */
function ProgressBar({ approved, drafted, total }: { approved: number; drafted: number; total: number }) {
  const inDraft = Math.max(0, drafted - approved);
  const rest = Math.max(0, total - approved - inDraft);
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div role="img" aria-label={`${count(approved, "answer")} approved, ${inDraft} more drafted, ${rest} not drafted, of ${total}`} className="flex h-2 gap-px overflow-hidden rounded-bar bg-track">
      {approved > 0 && <span className="h-full min-w-1 bg-fill-strong" style={{ width: pct(approved) }} />}
      {inDraft > 0 && <span className="h-full min-w-1 bg-data-3" style={{ width: pct(inDraft) }} />}
    </div>
  );
}
