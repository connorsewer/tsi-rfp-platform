import { cn } from "@/lib/utils";

/**
 * A quantity against a whole: a thin neutral bar with the figure beside it. Never a
 * verdict hue; a bar that means "over the line" says so in words next to it.
 */
export function Meter({
  value,
  max = 1,
  label,
  valueText,
  className,
  barClassName,
}: {
  value: number;
  max?: number;
  /** The accessible name, e.g. "Spend against the ceiling". */
  label: string;
  /** Shown to the right of the bar, e.g. "$3.10 of $10". Omit to show the bar alone. */
  valueText?: React.ReactNode;
  className?: string;
  barClassName?: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        className={cn("relative h-1.5 w-24 shrink-0 overflow-hidden rounded-bar bg-track", barClassName)}
      >
        <span className="absolute inset-y-0 left-0 rounded-bar bg-fill-strong transition-[width] duration-(--dur-3) ease-out-ui" style={{ width: `${pct * 100}%` }} />
      </span>
      {valueText !== undefined && <span className="text-meta whitespace-nowrap text-muted-foreground tabular-nums">{valueText}</span>}
    </span>
  );
}
