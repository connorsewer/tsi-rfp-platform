export type Band = "low" | "medium" | "high";

/** Thresholds are fixed copy from the work order: low < 0.6, medium < 0.8, high. */
export function bandFor(value: number): Band {
  if (value < 0.6) return "low";
  if (value < 0.8) return "medium";
  return "high";
}

const TONE: Record<Band, string> = {
  low: "border-gov-red/35 bg-gov-red-tint text-gov-red",
  medium: "border-gov-amber/35 bg-gov-amber-tint text-gov-amber",
  high: "border-gov-green/35 bg-gov-green-tint text-gov-green",
};

/** A bare number is never shown without its band (.impeccable.md). */
export function ConfidenceBand({ value, name = "Confidence" }: { value: number | null | undefined; name?: string }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">Not scored</span>;
  const band = bandFor(value);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={`inline-flex items-center rounded-sm border px-2 py-0.5 text-xs font-semibold ${TONE[band]}`}>
        {band.charAt(0).toUpperCase() + band.slice(1)}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {value.toFixed(2)}
        <span className="sr-only"> {name.toLowerCase()}, band low under 0.6, medium under 0.8, high at or above 0.8</span>
      </span>
    </span>
  );
}
