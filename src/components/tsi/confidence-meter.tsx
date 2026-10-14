import { bandFor } from "@/lib/draft/confidence";
import { cn } from "@/lib/utils";

const BAND_WORD = { low: "Low", medium: "Medium", high: "High" } as const;
const FILLED = { low: 1, medium: 2, high: 3 } as const;

/**
 * Confidence is a quantity, not a verdict: three neutral bars, the band word,
 * the number. Never a governance hue (DESIGN.md "Confidence meter"). A table cell drops the number
 * (`score={false}`): the band word says it, and the detail beside the table carries the score
 * (design audit B14).
 */
export function ConfidenceMeter({ value, name = "Confidence", className, showName = false, score = true }: { value: number | null | undefined; name?: string; className?: string; showName?: boolean; score?: boolean }) {
  if (value === null || value === undefined) return <span className={cn("text-meta text-muted-foreground", className)}>Not scored</span>;
  const band = bandFor(value);
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-meta whitespace-nowrap text-muted-foreground tabular-nums", className)} data-band={band}>
      {showName && <span>{name}</span>}
      <span aria-hidden className="inline-flex items-end gap-0.5">
        {[0, 1, 2].map((i) => (
          <i key={i} className={cn("h-2.5 w-[3px] rounded-[1px]", i < FILLED[band] ? "bg-fill-strong" : "bg-data-3")} />
        ))}
      </span>
      {/* Rule 8: a band word is content, so 400; the bars and the ink carry it. */}
      <span className="text-foreground">{BAND_WORD[band]}</span>
      {score && <span>{value.toFixed(2)}</span>}
      <span className="sr-only"> {name.toLowerCase()}</span>
    </span>
  );
}

/** The band legend, said once per screen beside the meters it explains (design audit RF-22). */
export const BAND_LEGEND = "Low is under 0.6, medium under 0.8, high 0.8 and above.";
