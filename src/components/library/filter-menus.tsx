"use client";

import { ChevronDown, ListFilter, X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE } from "@/components/tsi/text-link";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CLEANUP_LISTS, cleanupListLabel, cleanupListWords } from "@/lib/library/cleanup-lists";
import type { FacetKey, FacetOption } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { FACET_TITLES, facetLabel, fmt } from "./labels";

/**
 * D-258 part 2. The Library's filters live in the toolbar (rule 16): one Filter menu with a submenu per
 * facet, each value with its count; what's on shows as chips under the toolbar; the cleanup lists are
 * saved views in the View menu. The URL params are the facet column's, so links and Ask's view still read.
 */

/** The facets the Filter menu offers, in its order. The cleanup lists are the View menu's. */
export const MENU_FACETS = ["trust", "lob", "topic", "owner", "cleanup", "type", "origin", "shelf"] as const satisfies readonly FacetKey[];
type MenuFacet = (typeof MENU_FACETS)[number];

type FacetState = {
  counts: Record<FacetKey, FacetOption[]>;
  selected: Partial<Record<FacetKey, string[]>>;
  names?: Record<string, string>;
};

/** Rule 7: a facet with one value filters nothing, so it isn't offered unless it is filtering. */
const offered = (options: FacetOption[], on: string[]) => on.length > 0 || options.filter((o) => o.count > 0).length >= 2;

export const FILTER_TRIGGER_ID = "library-filter";

export function FilterMenu({ counts, selected, names, onToggle }: FacetState & { onToggle: (facet: FacetKey, value: string) => void }) {
  const active = MENU_FACETS.reduce((n, k) => n + (selected[k]?.length ?? 0), 0);
  const facets = MENU_FACETS.filter((k) => offered(counts[k], selected[k] ?? []));
  return (
    <DropdownMenu>
      <Tip text="Filter (F)">
        <DropdownMenuTrigger
          id={FILTER_TRIGGER_ID}
          aria-label={active ? `Filter: ${active} on` : "Filter"}
          className={buttonVariants({ variant: "ghost", size: "sm", className: "text-foreground" })}
        >
          <ListFilter aria-hidden className="text-muted-foreground" />
          <span className="@max-3xl:sr-only">Filter</span>
          {active > 0 && <span className="text-meta font-normal text-tertiary tabular-nums">{active}</span>}
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        {facets.map((k) => {
          const on = selected[k] ?? [];
          return (
            <DropdownMenuSub key={k}>
              <DropdownMenuSubTrigger>
                {FACET_TITLES[k]}
                {on.length > 0 && <span className="ml-auto pl-3 text-meta text-tertiary tabular-nums">{on.length}</span>}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-[min(420px,70dvh)] min-w-56 overflow-y-auto">
                {counts[k].map((o) => (
                  <DropdownMenuCheckboxItem key={o.value} checked={on.includes(o.value)} onCheckedChange={() => onToggle(k, o.value)} closeOnClick={false} className={cn(o.count === 0 && !on.includes(o.value) && "text-tertiary")}>
                    <span className="min-w-0 flex-1 truncate">{facetLabel(k, o.value, names)}</span>
                    <span className="pl-4 text-meta text-tertiary tabular-nums">{fmt(o.count)}</span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What's filtering, one removable chip per value with what it leaves; neutral, since a count takes no verdict hue (rule 12). */
export function FilterChips({ counts, selected, names, onToggle, onClear }: FacetState & { onToggle: (facet: FacetKey, value: string) => void; onClear: () => void }) {
  const chips = MENU_FACETS.flatMap((k: MenuFacet) => (selected[k] ?? []).map((v) => ({ k, v, count: counts[k].find((o) => o.value === v)?.count ?? 0 })));
  if (chips.length === 0) return null;
  return (
    // One line (rule 16): past the pane's width the row scrolls rather than wraps.
    <div role="group" aria-label="Filters on" className="flex h-10 items-center gap-1.5 overflow-x-auto border-b border-border px-3 text-table [scrollbar-width:none]">
      {chips.map(({ k, v, count }) => {
        const text = `${FACET_TITLES[k]}: ${facetLabel(k, v, names)}`;
        return (
          <span key={`${k}:${v}`} className="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm border border-border bg-surface-subtle pr-0.5 pl-2 whitespace-nowrap">
            <span className="text-muted-foreground">{FACET_TITLES[k]}:</span>
            {facetLabel(k, v, names)}
            <span className="text-meta text-tertiary tabular-nums">· {fmt(count)}</span>
            <button type="button" aria-label={`Remove ${text}`} onClick={() => onToggle(k, v)} className="grid size-5 place-items-center rounded-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
              <X aria-hidden className="size-3.5" />
            </button>
          </span>
        );
      })}
      <button type="button" onClick={onClear} className={cn(LINK_ALONE, "shrink-0 rounded-sm px-1")}>
        Clear filters
      </button>
    </div>
  );
}

/** The saved views: every entry, or one person's cleanup list (Nikki's owner rule, cleanup-lists.ts). */
export function ViewMenu({ list, counts, total, onChange }: { list: string[]; counts: FacetOption[]; total: number; onChange: (list: string | null) => void }) {
  const value = list.length === 1 ? list[0] : list.length ? "many" : "";
  const name = value ? cleanupListWords(list) : "All entries";
  return (
    <DropdownMenu>
      <Tip text={`View: ${name}`}>
        <DropdownMenuTrigger aria-label={`View: ${name}`} className={buttonVariants({ variant: "ghost", size: "sm", className: "max-w-56 shrink-0 text-foreground" })}>
          <span className="truncate @max-3xl:hidden">{name}</span>
          {/* In a narrow pane the list's owner names it: "Neil's list". */}
          <span className="truncate @3xl:hidden">{list.length === 1 ? `${cleanupListLabel(list[0])}'s list` : name}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start" className="w-auto min-w-56">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange((v as string) || null)}>
          <DropdownMenuRadioItem value="" closeOnClick>
            <span className="flex-1">All entries</span>
            <span className="pl-4 text-meta text-tertiary tabular-nums">{fmt(total)}</span>
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Cleanup lists</DropdownMenuLabel>
            {CLEANUP_LISTS.map((l) => (
              <DropdownMenuRadioItem key={l.key} value={l.key} closeOnClick>
                <span className="flex-1">{cleanupListWords([l.key])}</span>
                <span className="pl-4 text-meta text-tertiary tabular-nums">{fmt(counts.find((o) => o.value === l.key)?.count ?? 0)}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
