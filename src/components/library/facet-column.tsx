"use client";

import { useId, useState } from "react";
import { ListFilter } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { FACET_KEYS, type FacetKey, type FacetOption } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { countGrouped } from "@/lib/format/count";
import { FACET_TITLES, facetLabel, fmt } from "./labels";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE } from "@/components/tsi/text-link";

const TOP = 8;

function FacetGroup({
  facet,
  options,
  selected,
  onToggle,
  onClear,
  roomy,
  names,
}: {
  roomy?: boolean;
  names?: Record<string, string>;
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
  // Rule 7: a facet with one value ("Shelf: Answers 78") filters nothing, so it is not drawn unless it is filtering.
  if (options.filter((o) => o.count > 0).length < 2 && selected.length === 0) return null;
  return (
    <fieldset className="mb-3.5 min-w-0">
      <legend className="float-left mb-1 flex h-5 w-full items-center text-meta font-semibold text-muted-foreground" id={`${id}-legend`}>
        {FACET_TITLES[facet]}
        {selected.length > 0 ? (
          <button type="button" onClick={onClear} className={cn(LINK_ALONE, "ml-auto px-1 text-meta font-normal")}>
            Clear
          </button>
        ) : (
          options.length > TOP && <span className="ml-auto font-normal text-tertiary tabular-nums">{fmt(options.length)}</span>
        )}
      </legend>
      <ul className="clear-both">
        {shown.map((o, i) => {
          const on = selected.includes(o.value);
          const text = facetLabel(facet, o.value, names);
          return (
            <li key={o.value}>
              <Tip plain text={`${text}: ${fmt(o.count)}`}><label
                className={cn(
                  // LI-11: the ring on the whole row, not the 14 px box. LI-17: finger-sized rows in the phone sheet.
                  "flex cursor-pointer items-center gap-2 rounded-xs px-1 text-table hover:bg-surface-hover has-[:focus-visible]:focus-ring",
                  roomy ? "h-10" : "h-[26px]",
                  o.count === 0 && !on && "text-tertiary",
                )}
              >
                {/* Base UI's box is a span beside a hidden input; the label names only the input, so the box takes the words by id. */}
                <Checkbox
                  data-facet-input
                  aria-labelledby={`${id}-${i}`}
                  checked={on}
                  onCheckedChange={() => onToggle(o.value)}
                  className={cn("after:hidden focus-visible:outline-none!", roomy ? "size-4" : "size-3.5 [&_svg]:size-3")}
                />
                <span id={`${id}-${i}`} className="min-w-0 flex-1 truncate">{text}</span>
                <span className="text-meta text-tertiary tabular-nums">{fmt(o.count)}</span>
              </label></Tip>
            </li>
          );
        })}
      </ul>
      {(hidden > 0 || all) && options.length > TOP && (
        <button type="button" onClick={() => setAll((a) => !a)} className={cn(LINK_ALONE, "mt-0.5 h-6 px-1 text-meta")}>
          {all ? "Show fewer" : `Show all ${fmt(options.length)}`}
        </button>
      )}
    </fieldset>
  );
}

type FacetProps = {
  counts: Record<FacetKey, FacetOption[]>;
  selected: Partial<Record<FacetKey, string[]>>;
  onToggle: (facet: FacetKey, value: string) => void;
  onClear: (facet: FacetKey) => void;
  /** Person id to name, for the Owner facet. */
  names?: Record<string, string>;
};

function FacetGroups({ counts, selected, onToggle, onClear, roomy, names }: FacetProps & { roomy?: boolean }) {
  return FACET_KEYS.map((k) => <FacetGroup key={k} roomy={roomy} names={names} facet={k} options={counts[k]} selected={selected[k] ?? []} onToggle={(v) => onToggle(k, v)} onClear={() => onClear(k)} />);
}

/** content-home.md FacetFilter column: checkbox lists with counts, top 8 then "Show all N". State lives in the URL. */
export function FacetColumn(props: FacetProps) {
  return (
    <aside id="library-facets" aria-label="Filters" className="sticky top-0 max-h-[calc(100dvh-44px)] self-start overflow-y-auto py-3 pr-2.5 pl-5 @max-2xl/library:hidden">
      {/* LI-11: about 35 filter boxes sit before the first result in tab order. */}
      <button
        type="button"
        onClick={() => document.querySelector<HTMLElement>('table[aria-label="Library entries"] tbody a')?.focus()}
        className={cn(LINK_ALONE, "sr-only focus-visible:not-sr-only focus-visible:mb-2 focus-visible:block focus-visible:rounded-sm focus-visible:px-1 focus-visible:text-table")}
      >
        Skip to results
      </button>
      <FacetGroups {...props} />
    </aside>
  );
}

/**
 * Below md the column has no room, so the same filters open in a sheet from a Filters button.
 * Each tick applies at once, as in the column; the footer says how many entries are left.
 */
export function FacetSheet({ shown, ...props }: FacetProps & { shown: number }) {
  const [open, setOpen] = useState(false);
  const active = FACET_KEYS.reduce((n, k) => n + (props.selected[k]?.length ?? 0), 0);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className={buttonVariants({ variant: "ghost", size: "sm", className: "@2xl/library:hidden" })}>
        <ListFilter aria-hidden />
        Filters
        {active > 0 && <span className="text-meta font-normal text-tertiary tabular-nums">{active}</span>}
      </SheetTrigger>
      <SheetContent side="left" className="w-[300px] max-w-[85vw] gap-0 p-0">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle>Filters</SheetTitle>
        </SheetHeader>
        <div aria-label="Filters" role="group" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <FacetGroups {...props} roomy />
        </div>
        <div className="border-t border-border px-4 py-3">
          <Button className="w-full" onClick={() => setOpen(false)}>
            Show {countGrouped(shown, "entry", "entries")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
