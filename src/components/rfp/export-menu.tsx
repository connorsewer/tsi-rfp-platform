"use client";

import { ChevronDown, Download } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** What Export offers; the header's More menu lists the same items as a group where Export itself is folded away (D-332). */
export interface ExportOffer {
  approved: number;
  word: boolean;
}

/** Export's items, shared by its own menu and the More menu's group, so the two never drift. */
export function ExportItems({ rfpId, approved, word, separate = true }: ExportOffer & { rfpId: string; separate?: boolean }) {
  const base = `/rfps/${rfpId}`;
  return (
    <>
      {word && <DropdownMenuItem render={<a href={`${base}/export/word`} download />}>Entire draft in Word, as it stands</DropdownMenuItem>}
      {word && approved > 0 && <DropdownMenuItem render={<a href={`${base}/export/word?copy=approved`} download />}>Approved answers in Word</DropdownMenuItem>}
      <DropdownMenuItem render={<Link href={`${base}/drafting/proposal`} />}>Branded proposal</DropdownMenuItem>
      {separate && <DropdownMenuSeparator />}
      <DropdownMenuItem render={<Link href={`${base}/export`} />}>Everything else</DropdownMenuItem>
    </>
  );
}

/**
 * D-178. One Export in the RFP header from Draft on,
 * whatever page is open: every question with its answer as it stands (blank ones included) or the
 * approved answers in Word, the branded proposal, and the Export page for everything else. The Word
 * copies show only to someone the Word routes serve (`word`, lib/export/takes-word.ts).
 */
export function ExportMenu({ rfpId, approved, word = false, className }: { rfpId: string; approved: number; word?: boolean; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger data-export render={<Button variant="outline" size="sm" className={cn("ml-auto shrink-0 data-popup-open:bg-surface-hover", className)} />}>
        <Download aria-hidden />
        Export
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56">
        <ExportItems rfpId={rfpId} approved={approved} word={word} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
