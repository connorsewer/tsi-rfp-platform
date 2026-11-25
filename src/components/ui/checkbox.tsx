"use client"

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"
import { cn } from "@/lib/utils"
import { CheckIcon, MinusIcon } from "lucide-react"


function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer relative flex size-4 shrink-0 items-center justify-center rounded-xs border border-input bg-surface transition-colors duration-(--dur-1) outline-none group-data-[disabled=true]/field:opacity-50 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        // Always in the page and only hidden when the box is clear, so a tick changes how the box looks and never what is
        // in it: a mark added inside a table cell makes the browser lay the whole table out again (about 0.2 s at 750 rows).
        keepMounted
        // "Some picked" shows a dash, not the same tick as "all picked".
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5 data-unchecked:not-data-indeterminate:invisible data-indeterminate:[&>svg:first-child]:hidden [&:not([data-indeterminate])>svg:last-child]:hidden"
      >
        <CheckIcon />
        <MinusIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
