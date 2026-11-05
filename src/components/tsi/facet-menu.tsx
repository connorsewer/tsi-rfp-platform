"use client";

import { Menu } from "@base-ui/react/menu";
import { Radio } from "@base-ui/react/radio";
import { Check, ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { label } from "@/components/rfp/labels";
import { RadioGroup } from "@/components/ui/radio-group";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { POPUP_MOTION } from "@/components/ui/popup-motion";
import { cn } from "@/lib/utils";
import { useDragSheet } from "./drag-sheet";
import { Tip } from "./tip";
import { usePhone } from "./use-phone";

// D-376: on touch the press reaches 44 px (8 px above and below the 28 px chip), as the phone row leaves room for (D-293).
const TRIGGER = "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 inline-flex h-7 shrink-0 items-center gap-1 rounded-sm whitespace-nowrap border px-2 text-control outline-none hover:bg-surface-hover focus-visible:focus-ring data-popup-open:bg-surface-hover";

/** One facet as a menu button: "Kind: Question". The FacetFilter pattern, one value at a time. */
export function FacetMenu({
  name,
  value,
  options,
  onChange,
  labelFor = label,
  tip,
  anyLabel = "Any",
  count,
  faceFor,
}: {
  name: string;
  value: string | null;
  options: readonly string[];
  onChange: (v: string | null) => void;
  labelFor?: (v: string) => string;
  /** D-393: a shorter form of the picked value for the chip itself, when the full words could push the toolbar's acts out of the row (a long file name). The menu keeps the full words. */
  faceFor?: (v: string) => string;
  /** The rule the facet carries, in its tooltip ("Only Questions go to Draft."). */
  tip?: string;
  /** The no-filter item's words, when "Any" doesn't say it ("Every fact"). */
  anyLabel?: string;
  /** How many rows each choice would show, at the item's end. A choice with none says 0 and stays pickable (rule 7). */
  count?: (v: string) => number;
}) {
  const phone = usePhone();
  if (phone) return <FacetSheet name={name} value={value} options={options} onChange={onChange} labelFor={labelFor} faceFor={faceFor} tip={tip} anyLabel={anyLabel} count={count} />;
  const ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm pr-2 pl-1.5 outline-none select-none data-highlighted:bg-surface-hover";
  return (
    <Menu.Root>
      <Tip text={tip}><Menu.Trigger className={cn(TRIGGER, value ? "border-activity bg-selection font-medium" : "border-border-strong bg-surface")}>
        <Face name={name} value={value} labelFor={labelFor} faceFor={faceFor} />
      </Menu.Trigger></Tip>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="start" className="z-50">
          <Menu.Popup className={cn("max-h-(--available-height) min-w-[180px] origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 text-control text-popover-foreground shadow-overlay outline-none", POPUP_MOTION)}>
            <Menu.RadioGroup value={value ?? ""} onValueChange={(v) => onChange((v as string) || null)}>
              {["", ...options].map((o) => (
                <Menu.RadioItem key={o || "any"} value={o} className={ITEM}>
                  <span className="grid size-4 place-items-center">
                    <Menu.RadioItemIndicator>
                      <Check aria-hidden className="size-3.5" />
                    </Menu.RadioItemIndicator>
                  </span>
                  <span className="flex-1">{o ? labelFor(o) : anyLabel}</span>
                  {o && count && <span className="pl-4 text-tertiary tabular-nums">{count(o)}</span>}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function Face({ name, value, labelFor, faceFor }: { name: string; value: string | null; labelFor: (v: string) => string; faceFor?: (v: string) => string }) {
  const full = value ? labelFor(value) : "";
  const face = value && faceFor ? faceFor(value) : full;
  return (
    <>
      <span>
        {name}
        {value && ":"}
      </span>
      {value && (
        <span className="text-muted-foreground" title={face !== full ? full : undefined}>
          {face !== full && <span className="sr-only">{full}</span>}
          <span aria-hidden={face !== full ? true : undefined}>{face}</span>
        </span>
      )}
      <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
    </>
  );
}

/**
 * D-287: on a phone the facet's choices rise in a bottom sheet, in thumb reach, with the list still in view above
 * it (Jira's filter sheet). Same choices and words, 44 px rows. One choice at a time, so a tap picks it and closes
 * the sheet; the first row (Any) clears it. A drag down on the handle, the scrim or Close leaves it as it was.
 */
function FacetSheet({
  name,
  value,
  options,
  onChange,
  labelFor,
  faceFor,
  tip,
  anyLabel,
  count,
}: {
  name: string;
  value: string | null;
  options: readonly string[];
  onChange: (v: string | null) => void;
  labelFor: (v: string) => string;
  faceFor?: (v: string) => string;
  tip?: string;
  anyLabel: string;
  count?: (v: string) => number;
}) {
  const [open, setOpen] = useState(false);
  const drag = useDragSheet({ onDown: () => setOpen(false) });
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {/* The chip keeps its 28 px face; its press reaches 8 px above and below it (D-293), into the row's padding. */}
      <SheetTrigger className={cn(TRIGGER, "relative after:absolute after:-inset-y-2 after:inset-x-0", value ? "border-activity bg-selection font-medium" : "border-border-strong bg-surface")}>
        <Face name={name} value={value} labelFor={labelFor} faceFor={faceFor} />
      </SheetTrigger>
      <SheetContent side="bottom" showCloseButton={false} style={drag.style} className="max-h-[80dvh] gap-0">
        <div {...drag.handle} className="shrink-0 touch-none">
          <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-border-strong" />
          <div className="flex items-center gap-2 py-1 pr-1 pl-4">
            <SheetTitle className="min-w-0 flex-1 truncate">{name}</SheetTitle>
            <SheetClose aria-label="Close" className="inline-grid size-11 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
              <X aria-hidden className="size-4" />
            </SheetClose>
          </div>
          {tip && <SheetDescription className="px-4 pb-2">{tip}</SheetDescription>}
        </div>
        <RadioGroup
          aria-label={name}
          value={value ?? ""}
          onValueChange={(v) => onChange((v as string) || null)}
          className="min-h-0 gap-0 overflow-y-auto overscroll-contain border-t border-border px-2 py-2"
        >
          {["", ...options].map((o) => (
            <Radio.Root
              key={o || "any"}
              value={o}
              // The choice already made closes the sheet too.
              onClick={() => setOpen(false)}
              className="flex h-11 w-full items-center gap-3 rounded-sm px-2 text-left text-body outline-none hover:bg-surface-hover focus-visible:focus-ring data-checked:font-semibold"
            >
              <span className="grid size-4 shrink-0 place-items-center">
                <Radio.Indicator>
                  <Check aria-hidden className="size-4" />
                </Radio.Indicator>
              </span>
              <span className="min-w-0 flex-1 truncate">{o ? labelFor(o) : anyLabel}</span>
              {o && count && <span className="shrink-0 pr-2 text-tertiary tabular-nums">{count(o)}</span>}
            </Radio.Root>
          ))}
        </RadioGroup>
      </SheetContent>
    </Sheet>
  );
}
