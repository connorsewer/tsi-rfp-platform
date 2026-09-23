"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, Columns3 } from "lucide-react";
import { SORTS, SORT_LABELS, type LibrarySort } from "@/lib/library/facets";
import { cn } from "@/lib/utils";
import { OPTIONAL_COLUMNS, OPTIONAL_LABELS, type OptionalColumn } from "./library-table";

const POPUP = "min-w-[200px] rounded-md border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-overlay outline-none origin-(--transform-origin) transition-opacity duration-(--dur-1) data-ending-style:opacity-0 data-starting-style:opacity-0";
const ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm pr-2 pl-1.5 outline-none select-none data-highlighted:bg-surface-hover";

/** Sort as a radio menu. "Best match" exists only while searching. */
export function SortMenu({ value, searching, onChange }: { value: LibrarySort | "match"; searching: boolean; onChange: (next: LibrarySort | "match") => void }) {
  const options: Array<LibrarySort | "match"> = searching ? ["match", ...SORTS] : [...SORTS];
  const labelFor = (v: LibrarySort | "match") => (v === "match" ? "Best match" : SORT_LABELS[v]);
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Sort: ${labelFor(value)}`}
        className="inline-flex h-7 items-center gap-1 rounded-sm border border-border-strong bg-surface px-2 text-[13px] font-medium text-foreground outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-popup-open:bg-surface-hover"
      >
        {labelFor(value)}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-50">
          <Menu.Popup className={POPUP}>
            <Menu.RadioGroup value={value} onValueChange={(v) => onChange(v as LibrarySort | "match")}>
              {options.map((o) => (
                <Menu.RadioItem key={o} value={o} className={ITEM}>
                  <span className="grid size-4 place-items-center">
                    <Menu.RadioItemIndicator>
                      <Check aria-hidden className="size-3.5" />
                    </Menu.RadioItemIndicator>
                  </span>
                  {labelFor(o)}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The hidden-by-default columns (content-home.md): Owner, Last used, Last reviewed, Origin, Type, Length. */
export function ColumnsMenu({ shown, onToggle }: { shown: OptionalColumn[]; onToggle: (col: OptionalColumn, on: boolean) => void }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-[13px] font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-popup-open:bg-surface-hover">
        <Columns3 aria-hidden className="size-3.5" />
        Columns
        {shown.length > 0 && <span className="text-xs text-tertiary tabular-nums">+{shown.length}</span>}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-50">
          <Menu.Popup className={POPUP}>
            <div className="px-1.5 pt-1 pb-1.5 text-xs text-muted-foreground">Show columns</div>
            {OPTIONAL_COLUMNS.map((c) => (
              <Menu.CheckboxItem key={c} checked={shown.includes(c)} onCheckedChange={(on) => onToggle(c, on)} closeOnClick={false} className={ITEM}>
                <span className={cn("grid size-3.5 place-items-center rounded-[3px] border", shown.includes(c) ? "border-primary bg-primary text-primary-foreground" : "border-border-strong bg-surface")}>
                  <Menu.CheckboxItemIndicator>
                    <Check aria-hidden strokeWidth={3} className="size-2.5" />
                  </Menu.CheckboxItemIndicator>
                </span>
                {OPTIONAL_LABELS[c]}
              </Menu.CheckboxItem>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
