"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { label } from "@/components/rfp/labels";
import { cn } from "@/lib/utils";
import { Tip } from "./tip";

/** One facet as a menu button: "Kind: Question". The FacetFilter pattern, one value at a time. */
export function FacetMenu({
  name,
  value,
  options,
  onChange,
  labelFor = label,
  tip,
  anyLabel = "Any",
}: {
  name: string;
  value: string | null;
  options: readonly string[];
  onChange: (v: string | null) => void;
  labelFor?: (v: string) => string;
  /** The rule the facet carries, in its tooltip ("Only Questions go to Draft."). */
  tip?: string;
  /** The no-filter item's words, when "Any" doesn't say it ("Every fact"). */
  anyLabel?: string;
}) {
  const ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm pr-2 pl-1.5 outline-none select-none data-highlighted:bg-surface-hover";
  return (
    <Menu.Root>
      <Tip text={tip}><Menu.Trigger
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1 rounded-sm whitespace-nowrap border px-2 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring data-popup-open:bg-surface-hover",
          value ? "border-activity bg-selection font-medium" : "border-border-strong bg-surface",
        )}
      >
        {name}
        {value && <span className="text-muted-foreground">: {labelFor(value)}</span>}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Menu.Trigger></Tip>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="start" className="z-50">
          <Menu.Popup className="min-w-[180px] rounded-md border border-border bg-popover p-1 text-table text-popover-foreground shadow-overlay outline-none">
            <Menu.RadioGroup value={value ?? ""} onValueChange={(v) => onChange((v as string) || null)}>
              {["", ...options].map((o) => (
                <Menu.RadioItem key={o || "any"} value={o} className={ITEM}>
                  <span className="grid size-4 place-items-center">
                    <Menu.RadioItemIndicator>
                      <Check aria-hidden className="size-3.5" />
                    </Menu.RadioItemIndicator>
                  </span>
                  {o ? labelFor(o) : anyLabel}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
