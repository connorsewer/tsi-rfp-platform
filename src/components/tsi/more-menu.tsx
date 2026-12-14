"use client";

import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * Where a region's acts past the first primary and the one secondary go (DESIGN.md rule 10). One trigger, the
 * word "More", at the inline end of the region; the items are `DropdownMenuItem`s (a link item takes
 * `render={<Link href=… />}`). Shared by PageHeader, ListToolbar and the Workbench detail, so no region draws a
 * third button.
 */
export function MoreMenu({
  label = "More",
  size = "sm",
  pending = false,
  finalFocus,
  dotsOnPhone = false,
  children,
}: {
  label?: React.ReactNode;
  /** `sm` in a toolbar or band; `default` beside a page header's buttons, so the row keeps one height. */
  size?: "sm" | "default";
  /** An item's act is running (a mailbox check, say): the trigger shows it, as its button would have. */
  pending?: boolean;
  /** Where focus goes when the menu closes; false leaves it where an item put it (an editor the item opened). */
  finalFocus?: () => boolean;
  /** D-618: below md the trigger is its dots alone, 44 px wide on touch; its name stays "More" for a screen reader. */
  dotsOnPhone?: boolean;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size={size} pending={pending} className={cn("shrink-0 data-popup-open:bg-surface-hover", dotsOnPhone && "@max-md:pointer-coarse:min-w-11")} />}>
        {!pending && <Ellipsis aria-hidden />}
        {dotsOnPhone ? <span className="@max-md:sr-only">{label}</span> : label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44" finalFocus={finalFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
