"use client";

import { Check } from "lucide-react";
import { useId, useState } from "react";
import { FACET_KEYS, type FacetKey, type FacetOption } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { FACET_TITLES, facetLabel, fmt } from "./labels";

const TOP = 8;

function FacetGroup({
  facet,
  options,
  selected,
  onToggle,
  onClear,
}: {
  facet: FacetKey;
  options: FacetOption[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  const [all, setAll] = useState(false);
  const id = useId();
  // Keep a selected value visible even when it falls outside the top 8.
  const shown = all ? options : options.filter((o, i) => i < TOP || selected.includes(o.value));
  const hidden = options.length - shown.length;
  if (options.length === 0) return null;
  return (
    <fieldset className="mb-3.5 min-w-0">
      <legend className="float-left mb-1 flex h-5 w-full items-center text-xs text-muted-foreground" id={`${id}-legend`}>
        {FACET_TITLES[facet]}
        {selected.length > 0 ? (
          <button type="button" onClick={onClear} className="ml-auto rounded-xs px-1 text-xs text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
            Clear
          </button>
        ) : (
          options.length > TOP && <span className="ml-auto tabular-nums">{fmt(options.length)} total</span>
        )}
      </legend>
      <ul className="clear-both">
        {shown.map((o) => {
          const on = selected.includes(o.value);
          const text = facetLabel(facet, o.value);
          return (
            <li key={o.value}>
              <label
                className={cn(
                  "flex h-[26px] cursor-pointer items-center gap-2 rounded-[4px] px-1 text-[13px] hover:bg-surface-hover",
                  o.count === 0 && !on && "text-tertiary",
                )}
                title={`${text}: ${fmt(o.count)}`}
              >
                <span className="relative grid size-3.5 shrink-0 place-items-center">
                  <input
                    type="checkbox"
                    data-facet-input
                    checked={on}
                    onChange={() => onToggle(o.value)}
                    className="peer size-3.5 appearance-none rounded-[3px] border border-border-strong bg-surface checked:border-primary checked:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  />
                  <Check aria-hidden strokeWidth={3} className="pointer-events-none absolute size-2.5 text-primary-foreground opacity-0 peer-checked:opacity-100" />
                </span>
                <span className="min-w-0 flex-1 truncate">{text}</span>
                <span className="text-xs text-tertiary tabular-nums">{fmt(o.count)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {(hidden > 0 || all) && options.length > TOP && (
        <button type="button" onClick={() => setAll((a) => !a)} className="mt-0.5 h-6 rounded-[4px] px-1 text-xs text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus">
          {all ? "Show fewer" : `Show all ${fmt(options.length)}`}
        </button>
      )}
    </fieldset>
  );
}

/** content-home.md FacetFilter column: checkbox lists with counts, top 8 then "Show all N". State lives in the URL. */
export function FacetColumn({
  counts,
  selected,
  onToggle,
  onClear,
}: {
  counts: Record<FacetKey, FacetOption[]>;
  selected: Partial<Record<FacetKey, string[]>>;
  onToggle: (facet: FacetKey, value: string) => void;
  onClear: (facet: FacetKey) => void;
}) {
  return (
    <aside id="library-facets" aria-label="Filters" className="sticky top-0 max-h-[calc(100dvh-44px)] self-start overflow-y-auto py-3 pr-2.5 pl-5">
      {FACET_KEYS.map((k) => (
        <FacetGroup key={k} facet={k} options={counts[k]} selected={selected[k] ?? []} onToggle={(v) => onToggle(k, v)} onClear={() => onClear(k)} />
      ))}
    </aside>
  );
}
