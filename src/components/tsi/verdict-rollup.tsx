import { cn } from "@/lib/utils";
import { GovIconGlyph, FAMILY_CLASS } from "./governance-chip";
import { DEFAULT_ICON, rollupEntries, rollupName, type VerdictCounts } from "./governance-map";
import { Tip } from "@/components/tsi/tip";

/**
 * Counts in fixed order (blocked, contradicts, unverified, supports), zeros hidden,
 * counts spelled out in the accessible name. `suggested` dashes the edges when the
 * verdicts are a system's suggestion (for example candidate gates).
 */
export function VerdictRollup({ className, suggested, ...counts }: VerdictCounts & { className?: string; suggested?: boolean }) {
  const entries = rollupEntries(counts);
  if (entries.length === 0) return null;
  const name = rollupName(counts);
  return (
    <Tip plain text={name}><span role="img" aria-label={name} className={cn("inline-flex items-center gap-1", className)}>
      {entries.map(({ family, count }) => (
        <span
          key={family}
          aria-hidden
          className={cn(
            "inline-flex h-5 items-center gap-1 rounded-xs border pr-1.5 pl-1 text-meta leading-none font-semibold tabular-nums",
            // Audit 6 P8: counts side by side share one tinted style; only a lone blocked chip is filled.
            family === "blocked" ? "border-gov-blocked/30 bg-gov-blocked/10 text-gov-blocked" : FAMILY_CLASS[family],
            suggested && family !== "blocked" && "border-dashed bg-surface",
          )}
        >
          <GovIconGlyph icon={DEFAULT_ICON[family]} />
          {count}
        </span>
      ))}
    </span></Tip>
  );
}
