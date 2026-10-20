"use client";

import { ArrowDownUp, ChevronDown, Columns3, LayoutList, Table2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SORTS, SORT_LABELS, type LibrarySort } from "@/lib/library/facets";
import { OPTIONAL_COLUMNS, OPTIONAL_LABELS, type OptionalColumn } from "./library-table";

const CONTENT = "w-auto min-w-44";

/** Sort as a radio menu. "Best match" exists only while searching. */
export function SortMenu({ value, searching, onChange }: { value: LibrarySort | "match"; searching: boolean; onChange: (next: LibrarySort | "match") => void }) {
  const options: Array<LibrarySort | "match"> = searching ? ["match", ...SORTS] : [...SORTS];
  const labelFor = (v: LibrarySort | "match") => (v === "match" ? "Best match" : SORT_LABELS[v]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Sort: ${labelFor(value)}`} className={buttonVariants({ variant: "ghost", size: "sm", className: "text-foreground" })}>
        <span className="font-normal text-muted-foreground @max-3xl:sr-only">Sort</span>
        {/* On a phone the sort is its icon, so the toolbar stays two rows (rule 16); its name is in the label. */}
        <ArrowDownUp aria-hidden className="text-muted-foreground @xl:hidden" />
        <span className="@max-xl:sr-only">{labelFor(value)}</span>
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={CONTENT}>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as LibrarySort | "match")}>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o} value={o} closeOnClick>
              {labelFor(o)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const LIBRARY_LAYOUTS = ["list", "table"] as const;
export type LibraryLayout = (typeof LIBRARY_LAYOUTS)[number];
const LAYOUT_LABELS: Record<LibraryLayout, string> = { list: "Reading list", table: "Table" };

/** D-258: Entries read as a list by default; the table is for comparing and bulk work. "Show as", so "View" is the saved views' word. */
export function LayoutMenu({ value, onChange }: { value: LibraryLayout; onChange: (next: LibraryLayout) => void }) {
  const Icon = value === "table" ? Table2 : LayoutList;
  return (
    <DropdownMenu>
      <Tip text={`Show as: ${LAYOUT_LABELS[value]}`}>
        <DropdownMenuTrigger aria-label={`Show as: ${LAYOUT_LABELS[value]}`} className={buttonVariants({ variant: "ghost", size: "sm", className: "text-foreground" })}>
          <Icon aria-hidden className="text-muted-foreground" />
          <span className="@max-3xl:sr-only">{value === "table" ? "Table" : "List"}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className={CONTENT}>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as LibraryLayout)}>
          {LIBRARY_LAYOUTS.map((o) => (
            <DropdownMenuRadioItem key={o} value={o} closeOnClick>
              {LAYOUT_LABELS[o]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The hidden-by-default columns (content-home.md): Owner, Last used, Last reviewed, Origin, Type, Length. */
export function ColumnsMenu({ shown, onToggle }: { shown: OptionalColumn[]; onToggle: (col: OptionalColumn, on: boolean) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Columns" className={buttonVariants({ variant: "ghost", size: "sm", className: "@max-xl:hidden" })}>
        <Columns3 aria-hidden />
        <span>Columns</span>
        {shown.length > 0 && <span className="text-meta font-normal text-tertiary tabular-nums">+{shown.length}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={CONTENT}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Show columns</DropdownMenuLabel>
          {OPTIONAL_COLUMNS.map((c) => (
            <DropdownMenuCheckboxItem key={c} checked={shown.includes(c)} onCheckedChange={(on) => onToggle(c, on)} closeOnClick={false}>
              {OPTIONAL_LABELS[c]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
