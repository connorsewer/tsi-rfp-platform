"use client";

import { ChevronDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * A list's sort, as a radio menu at the toolbar's end (tables.md: sort syncs to the URL, so the caller keeps the value
 * there). On a phone the trigger reads "Sort" alone, so the toolbar stays two rows (rule 16) and no control is an
 * unnamed icon; the value is in the label.
 */
export function SortMenu<T extends string>({ value, options, labelFor, onChange }: { value: T; options: readonly T[]; labelFor: (v: T) => string; onChange: (next: T) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Sort: ${labelFor(value)}`} className={buttonVariants({ variant: "ghost", size: "sm", className: "text-foreground" })}>
        <span className="@xl:font-normal @xl:text-muted-foreground">Sort</span>
        <span className="@max-xl:sr-only">{labelFor(value)}</span>
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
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
