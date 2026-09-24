"use client";

import { ChevronDown, Columns3 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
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
        <span className="font-normal text-muted-foreground">Sort</span>
        {labelFor(value)}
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

/** The hidden-by-default columns (content-home.md): Owner, Last used, Last reviewed, Origin, Type, Length. */
export function ColumnsMenu({ shown, onToggle }: { shown: OptionalColumn[]; onToggle: (col: OptionalColumn, on: boolean) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Columns" className={buttonVariants({ variant: "ghost", size: "sm", className: "@max-[36rem]:px-1.5" })}>
        <Columns3 aria-hidden />
        <span className="@max-[36rem]:hidden">Columns</span>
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
