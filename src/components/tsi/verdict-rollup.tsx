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
            // D-198: blocked is always the filled slab, alone or beside other counts, so the hard stop stays the loudest mark.
            FAMILY_CLASS[family],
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

/** The loudest verdict's word, used where a row has room for one chip: "Blocked 2", "Contradicted 1". */
const LOUDEST_WORD = { blocked: "Blocked", contradicts: "Contradicted", unverified: "Unverified", supports: "Supported" } as const;

/**
 * One chip for the loudest verdict, its word and count, so a row reads without hover or colour. The
 * accessible name and the tooltip still give every count.
 */
export function VerdictWord({ className, ...counts }: VerdictCounts & { className?: string }) {
  const top = rollupEntries(counts)[0];
  if (!top) return null;
  const name = rollupName(counts);
  return (
    <Tip plain text={name}>
      <span role="img" aria-label={name} className={cn("inline-flex h-5 items-center gap-1 rounded-xs border pr-1.5 pl-1 text-meta leading-none whitespace-nowrap tabular-nums", FAMILY_CLASS[top.family], className)}>
        <GovIconGlyph icon={DEFAULT_ICON[top.family]} />
        {LOUDEST_WORD[top.family as keyof typeof LOUDEST_WORD]} {top.count}
      </span>
    </Tip>
  );
}
