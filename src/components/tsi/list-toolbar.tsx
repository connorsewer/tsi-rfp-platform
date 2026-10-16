"use client";

import { Search } from "lucide-react";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

/**
 * One list toolbar (DESIGN.md rule 16). The list's count sits on its own line above it; the toolbar
 * holds, in this order, the views (a Segmented track), the facets, Find, then the secondary acts at
 * the end. From a tablet's width up it is one row that never wraps: Find gives up width first, then
 * a track that won't fit becomes a select (sub-nav.tsx measures the row). Narrower, two rows: the
 * views and facets, then Find and the acts, Find on a line of its own where they won't share one.
 */
export function ListToolbar({ filters, find, acts, className }: { filters?: React.ReactNode; find?: React.ReactNode; acts?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("@container/bar", className)}>
      <div className="flex flex-col gap-2 @3xl/bar:flex-row @3xl/bar:flex-nowrap @3xl/bar:items-center">
        {filters && <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl/bar:contents">{filters}</div>}
        {(find || acts) && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl/bar:contents">
            {find}
            {acts && <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl/bar:contents">{acts}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Find, the one search field a list has: "Find…" in the field, what it finds in its accessible
 * name, Escape clears it. In a toolbar it takes the room the row has left, down to its minimum.
 */
export const FindField = forwardRef<HTMLInputElement, { value: string; onChange: (q: string | null) => void; label: string; placeholder?: string; className?: string }>(function FindField(
  { value, onChange, label, placeholder = "Find…", className },
  ref,
) {
  return (
    <label
      data-shrink
      className={cn(
        "flex h-(--control-h) min-w-36 flex-1 basis-full items-center gap-2 rounded-sm border border-input bg-surface px-2 transition-colors duration-(--dur-1) ease-out-ui focus-within:border-focus @3xl/bar:ml-auto @3xl/bar:max-w-[280px] @3xl/bar:basis-auto",
        className,
      )}
    >
      <Search aria-hidden className="size-3.5 shrink-0 text-tertiary" />
      <span className="sr-only">{label}</span>
      <input
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value || null)}
        onKeyDown={(e) => e.key === "Escape" && (e.currentTarget.blur(), onChange(null))}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-table outline-none placeholder:text-tertiary"
      />
    </label>
  );
});
