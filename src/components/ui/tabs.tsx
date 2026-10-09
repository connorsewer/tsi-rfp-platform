"use client"

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "@/lib/utils"

/**
 * Tabs inside a panel, drawn like the page tabs (SubNav): an underline on a hairline. Base UI
 * owns the roles, the roving focus and the arrow, Home and End keys (design audit B14: no
 * hand-built tablist).
 */
function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />
}

/** Arrow keys move to the next tab and pick it, as the app's other tab lists do (CS-14). */
function TabsList({ className, activateOnFocus = true, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      activateOnFocus={activateOnFocus}
      className={cn("flex max-w-full min-w-0 items-end gap-1 overflow-x-auto border-b border-border [scrollbar-width:none]", className)}
      {...props}
    />
  )
}

function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-tab"
      className={cn(
        "-mb-px inline-flex h-9 shrink-0 items-center gap-1 border-b-2 border-transparent px-2 text-table font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring focus-visible:-outline-offset-2 data-active:border-foreground data-active:text-foreground",
        className
      )}
      {...props}
    />
  )
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return <TabsPrimitive.Panel data-slot="tabs-panel" className={cn("outline-none focus-visible:focus-ring", className)} {...props} />
}

export { Tabs, TabsList, TabsTab, TabsPanel }
