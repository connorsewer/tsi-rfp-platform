"use client";

import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * Where a region's acts past the first primary and the one secondary go (DESIGN.md rule 10). One trigger, the
 * word "More", at the inline end of the region; the items are `DropdownMenuItem`s (a link item takes
 * `render={<Link href=… />}`). Shared by PageHeader, ListToolbar and the Workbench detail, so no region draws a
 * third button.
 */
export function MoreMenu({ label = "More", children }: { label?: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="shrink-0 data-popup-open:bg-surface-hover" />}>
        <Ellipsis aria-hidden />
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
