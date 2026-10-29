import { Check, Circle } from "lucide-react";
import type { CleanupFlag } from "@/lib/library/cleanup";
import type { CleanupLine } from "@/lib/library/cleanup-record";
import { shortDate } from "@/lib/library/labels";

/**
 * Every cleanup flag on an entry, by the names the Library's cleanup filters use: an open one
 * as its name, a settled one ticked with who settled it and when ("Marked general by Joanna,
 * Oct 23"). The entry page and the Library preview both show it; the entry page puts what the
 * cleanup pass found under each open flag (`found`).
 */
export function CleanupFlags({ lines, found = {} }: { lines: CleanupLine[]; found?: Partial<Record<CleanupFlag, React.ReactNode>> }) {
  if (!lines.length) return null;
  return (
    <ul className="flex flex-col gap-1.5 text-table">
      {lines.map((l, i) => (
        <li key={`${l.flag ?? "pair"}-${i}`} className="flex items-start gap-2">
          {/* A person's mark reads neutral, never green. */}
          {l.settled ? (
            <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <Circle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 text-pretty">
            <span className="sr-only">{l.settled ? "Resolved: " : "Open: "}</span>
            {l.label}
            {l.settled && (
              <span className="text-muted-foreground">
                . {l.settled.words}
                {l.settled.by ? ` by ${l.settled.by}` : ""}, {shortDate(l.settled.at)}
              </span>
            )}
            {!l.settled && l.flag && found[l.flag] && <span className="mt-0.5 block text-muted-foreground">{found[l.flag]}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
