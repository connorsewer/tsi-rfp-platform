"use client";

import { ChevronDown, Download } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * D-178 (Nikki, 8 Oct: "export the entire draft"). One Export in the RFP header from Draft on,
 * whatever page is open: every question with its answer as it stands (blank ones included) or the
 * approved answers in Word, the branded proposal, and the Export page for everything else. The Word
 * copies show only to someone the Word routes serve (`word`, lib/export/takes-word.ts).
 */
export function ExportMenu({ rfpId, approved, word = false }: { rfpId: string; approved: number; word?: boolean }) {
  const base = `/rfps/${rfpId}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="ml-auto shrink-0 data-popup-open:bg-surface-hover" />}>
        <Download aria-hidden />
        Export
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-56">
        {word && <DropdownMenuItem render={<a href={`${base}/export/word`} download />}>Entire draft in Word, as it stands</DropdownMenuItem>}
        {word && approved > 0 && <DropdownMenuItem render={<a href={`${base}/export/word?copy=approved`} download />}>Approved answers in Word</DropdownMenuItem>}
        <DropdownMenuItem render={<Link href={`${base}/drafting/proposal`} />}>Branded proposal</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href={`${base}/export`} />}>Everything else</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
