"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tip } from "@/components/tsi/tip";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";

export interface Choice<C extends string> {
  value: C;
  label: React.ReactNode;
  /** The line that says what it does, on hover; a host may leave it out. */
  tip?: string;
  /** After the label: a dashed "suggested" mark. */
  trailing?: React.ReactNode;
  /** A line under the label that says what the choice means. */
  hint?: React.ReactNode;
}

/**
 * DESIGN.md "One radio style": a flat vertical list, one line per choice, a ring that fills when
 * picked, a hover wash, never a bordered card. The trust decision and the intake outcome both draw
 * it. Nothing is preselected; the host says what a choice does under the list.
 * `columns={2}` (deciding one item) sets the list in two columns, read across, once its container is 32rem
 * wide; narrower it is one column again. On a touch screen each row is 44 px tall, and the ring itself is a
 * 44 px press (HIT_Y), so the press areas test reads it as one (D-373).
 */
export function ChoiceList<C extends string>({ labelledBy, value, onValueChange, choices, columns = 1, className, disabled }: { labelledBy: string; disabled?: boolean; value: C | null | ""; onValueChange: (v: C) => void; choices: Array<Choice<C>>; columns?: 1 | 2; className?: string }) {
  return (
    <RadioGroup aria-labelledby={labelledBy} disabled={disabled} value={value || null} onValueChange={(v) => onValueChange(v as C)} className={cn(columns === 2 ? "grid grid-cols-1 gap-x-4 @lg:grid-cols-2" : "flex flex-col", className)}>
      {choices.map((c) => {
        const on = value === c.value;
        return (
          <Tip key={c.value} plain text={c.tip}>
            <label className={cn("flex cursor-pointer items-start gap-2.5 rounded-sm px-2 py-1.5 transition-colors pointer-coarse:py-3 duration-(--dur-1) hover:bg-surface-hover", on && "bg-surface-hover")}>
              <Radio.Root
                value={c.value}
                className={cn(HIT_Y, "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-(--gray-500) bg-surface outline-none focus-visible:focus-ring data-checked:border-primary")}
              >
                <Radio.Indicator className="size-2 rounded-full bg-primary" />
              </Radio.Root>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-baseline gap-x-2 text-body">
                  <span className="min-w-0 text-pretty">{c.label}</span>
                  {c.trailing}
                </span>
                {c.hint && <span className="text-meta text-pretty text-muted-foreground">{c.hint}</span>}
              </span>
            </label>
          </Tip>
        );
      })}
    </RadioGroup>
  );
}
