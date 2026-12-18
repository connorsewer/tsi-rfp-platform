"use client";

import { useState } from "react";
import { ChevronDown, ListFilter, X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE } from "@/components/tsi/text-link";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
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
import type { SavedView } from "@/lib/library/view-params";
import { cn } from "@/lib/utils";
import { FACET_TITLES, facetLabel, fmt, type FacetNames } from "./labels";

/**
 * D-258 part 2. The Library's filters live in the toolbar (rule 16): one Filter menu with a submenu per
 * facet, each value with its count; what's on shows as chips under the toolbar; the cleanup lists are
 * saved views in the View menu. The URL params are the facet column's, so links and Ask's view still read.
 */

/** The facets the Filter menu offers, in its order. The cleanup lists are the View menu's. */
export const MENU_FACETS = ["trust", "sent", "lob", "topic", "owner", "bid", "added", "cleanup", "type", "origin", "shelf"] as const satisfies readonly FacetKey[];
type MenuFacet = (typeof MENU_FACETS)[number];

type FacetState = {
  counts: Record<FacetKey, FacetOption[]>;
  selected: Partial<Record<FacetKey, string[]>>;
  names?: FacetNames;
};

/** Rule 7: a facet with one value filters nothing, so it isn't offered unless it is filtering. */
const offered = (k: FacetKey, options: FacetOption[], on: string[]) => on.length > 0 || options.filter((o) => o.count > 0).length >= (ONE_CHOICE.has(k) ? 1 : 2);
/** A facet whose rows either carry its one value or none, so one value still filters (Sent before, Added from bid). */
const ONE_CHOICE = new Set<FacetKey>(["sent", "added"]);

export const FILTER_TRIGGER_ID = "library-filter";

export function FilterMenu({ counts, selected, names, onToggle }: FacetState & { onToggle: (facet: FacetKey, value: string) => void }) {
  const active = MENU_FACETS.reduce((n, k) => n + (selected[k]?.length ?? 0), 0);
  const facets = MENU_FACETS.filter((k) => offered(k, counts[k], selected[k] ?? []));
  return (
    <DropdownMenu>
      <Tip text="Filter (F)">
        <DropdownMenuTrigger
          id={FILTER_TRIGGER_ID}
          aria-label={active ? `Filter: ${active} on` : "Filter"}
          className={buttonVariants({ variant: "ghost", size: "sm", className: "text-foreground" })}
        >
          <ListFilter aria-hidden className="text-muted-foreground" />
          <span>Filter</span>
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
                <FacetOptions facet={k} options={counts[k]} on={on} names={names} onToggle={onToggle} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Past this many choices a facet that can grow long (bids, D-616) gets a Find box, as the Move menu has. */
const FIND_AT = 8;
const FINDS = new Set<FacetKey>(["bid", "added"]);

function FacetOptions({ facet, options, on, names, onToggle }: { facet: FacetKey; options: FacetOption[]; on: string[]; names?: FacetNames; onToggle: (facet: FacetKey, value: string) => void }) {
  const [find, setFind] = useState("");
  const labelled = options.map((o) => ({ ...o, label: facetLabel(facet, o.value, names) }));
  const words = find.trim().toLowerCase();
  const shown = words ? labelled.filter((o) => o.label.toLowerCase().includes(words)) : labelled;
  return (
    <>
      {FINDS.has(facet) && options.length > FIND_AT && (
        <div className="p-1">
          {/* Keys stay in the box: the menu would read a letter as a jump to the item that starts with it. */}
          <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()} placeholder="Find…" aria-label={`Find a ${FACET_TITLES[facet].toLowerCase()}`} />
        </div>
      )}
      {shown.map((o) => (
        <DropdownMenuCheckboxItem key={o.value} checked={on.includes(o.value)} onCheckedChange={() => onToggle(facet, o.value)} closeOnClick={false} className={cn(o.count === 0 && !on.includes(o.value) && "text-tertiary")}>
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
          <span className="pl-4 text-meta text-tertiary tabular-nums">{fmt(o.count)}</span>
        </DropdownMenuCheckboxItem>
      ))}
      {shown.length === 0 && <p className="px-2 py-1.5 text-table text-muted-foreground">No {FACET_TITLES[facet].toLowerCase()} matches.</p>}
    </>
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
        const label = facetLabel(k, v, names);
        const text = `${FACET_TITLES[k]}: ${label}`;
        // A long value (a bid name with its date) clips inside the chip, so its x always shows.
        return (
          <span key={`${k}:${v}`} className="inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-sm border border-border bg-surface-subtle pr-0.5 pl-2 whitespace-nowrap">
            <span className="shrink-0 text-muted-foreground">{FACET_TITLES[k]}:</span>
            <Tip text={label} plain>
              <span className="min-w-0 truncate">{label}</span>
            </Tip>
            <span className="shrink-0 text-meta text-tertiary tabular-nums">· {fmt(count)}</span>
            <button type="button" aria-label={`Remove ${text}`} onClick={() => onToggle(k, v)} className="grid size-5 shrink-0 place-items-center rounded-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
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

/** A view's count; one that matches nothing says so in words, so it doesn't read as broken. */
const Count = ({ n }: { n: number }) => <span className="pl-4 text-meta whitespace-nowrap text-tertiary tabular-nums">{n ? fmt(n) : "none now"}</span>;

/** One saved view as the View menu lists it, with what it matches now. */
export type MenuView = SavedView & { count: number };

export interface ViewMenuSaved {
  views: MenuView[];
  /** The saved view the Library is showing exactly, if any. */
  active: SavedView | null;
  me: string;
  superAdmin: boolean;
  /** Offered when filters are on that no view keeps yet, to a writer. */
  canSave: boolean;
  mayChange: (v: SavedView) => boolean;
  onPick: (v: SavedView) => void;
  onSave: () => void;
  onAssign: (v: SavedView) => void;
  onArchive: (v: SavedView) => void;
}

/**
 * The saved views: every entry, the views assigned to this person first (D-264), one person's cleanup list
 * (Nikki's owner rule, cleanup-lists.ts), and for a super admin everyone else's views by person.
 */
export function ViewMenu({ list, counts, total, onChange, saved }: { list: string[]; counts: FacetOption[]; total: number; onChange: (list: string | null) => void; saved?: ViewMenuSaved }) {
  const active = saved?.active ?? null;
  const value = active ? `view:${active.id}` : list.length === 1 ? list[0] : list.length ? "many" : "";
  const name = active ? active.name : value ? cleanupListWords(list) : "All entries";
  const views = saved?.views ?? [];
  const mine = views.filter((v) => v.assigneeId === saved?.me);
  // A writer sees their own and the views nobody is on; a super admin sees everyone's, by person.
  const others = views.filter((v) => v.assigneeId !== saved?.me && (saved?.superAdmin || !v.assigneeId));
  const byPerson = [...others.reduce((m, v) => m.set(v.assigneeName ?? "", [...(m.get(v.assigneeName ?? "") ?? []), v]), new Map<string, MenuView[]>())].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  const pick = (v: string) => {
    const view = v.startsWith("view:") ? views.find((x) => `view:${x.id}` === v) : null;
    if (view && saved) saved.onPick(view);
    else onChange(v || null);
  };
  const item = (v: MenuView) => (
    <DropdownMenuRadioItem key={v.id} value={`view:${v.id}`} closeOnClick>
      <span className="min-w-0 flex-1 truncate">{v.name}</span>
      <Count n={v.count} />
    </DropdownMenuRadioItem>
  );
  const changeable = active && saved?.mayChange(active);
  return (
    <DropdownMenu>
      <Tip text={`View: ${name}`}>
        <DropdownMenuTrigger aria-label={`View: ${name}`} className={buttonVariants({ variant: "ghost", size: "sm", className: "max-w-56 shrink-0 text-foreground" })}>
          {/* X-2: the menu says what it is at rest, so saved views and cleanup lists are found without a hover. */}
          <span className="truncate @max-3xl:hidden">
            <span className="font-normal text-muted-foreground">View: </span>
            {name}
          </span>
          {/* In a narrow pane the list's owner names it: "Neil's list". */}
          <span className="truncate @3xl:hidden">{!active && list.length === 1 ? `${cleanupListLabel(list[0])}'s list` : name}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start" className="max-h-[min(520px,75dvh)] w-auto max-w-80 min-w-56 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => pick(v as string)}>
          <DropdownMenuRadioItem value="" closeOnClick>
            <span className="flex-1">All entries</span>
            <span className="pl-4 text-meta text-tertiary tabular-nums">{fmt(total)}</span>
          </DropdownMenuRadioItem>
          {mine.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Assigned to me</DropdownMenuLabel>
                {mine.map(item)}
              </DropdownMenuGroup>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Cleanup lists</DropdownMenuLabel>
            {CLEANUP_LISTS.map((l) => (
              <DropdownMenuRadioItem key={l.key} value={l.key} closeOnClick>
                <span className="flex-1">{cleanupListWords([l.key])}</span>
                <Count n={counts.find((o) => o.value === l.key)?.count ?? 0} />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuGroup>
          {byPerson.map(([who, vs]) => (
            <DropdownMenuGroup key={who || "nobody"}>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{who ? `Assigned to ${who}` : "Not assigned"}</DropdownMenuLabel>
              {vs.map(item)}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuRadioGroup>
        {saved && (saved.canSave || changeable) && (
          <>
            <DropdownMenuSeparator />
            {saved.canSave && <DropdownMenuItem onClick={saved.onSave}>Save this view…</DropdownMenuItem>}
            {active && changeable && (
              <>
                <DropdownMenuItem onClick={() => saved.onAssign(active)}>Assign this view…</DropdownMenuItem>
                <DropdownMenuItem onClick={() => saved.onArchive(active)}>Archive this view…</DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
