"use client";

import { FileOutput } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { LibraryTab } from "@/lib/library/downloads";

/** The address of one tab's file: the tab's own query (Entries' search and filters, To review's view) plus the format. */
export function libraryDownloadHref(tab: LibraryTab, format: "csv" | "md", query?: URLSearchParams | string): string {
  const qs = new URLSearchParams(query);
  qs.set("format", format);
  return `/content/export/${tab}?${qs.toString()}`;
}

/**
 * D-510. Every Library tab's More menu ends with the same two downloads of what the tab shows: CSV for a
 * spreadsheet, Markdown for reading or another tool. Same words and order on each tab.
 */
export function LibraryDownloadItems({ tab, query }: { tab: LibraryTab; query?: URLSearchParams | string }) {
  return (
    <>
      <DropdownMenuItem render={<a href={libraryDownloadHref(tab, "csv", query)} download />}>
        <FileOutput aria-hidden />
        Download CSV
      </DropdownMenuItem>
      <DropdownMenuItem render={<a href={libraryDownloadHref(tab, "md", query)} download />}>
        <FileOutput aria-hidden />
        Download Markdown
      </DropdownMenuItem>
    </>
  );
}

/** The params Library › Facts keeps in its address (D-534): its file holds the rows the page shows. */
const FACTS_PARAMS = ["proof", "check", "owner", "cycle", "q", "sort"] as const;

/** Facts filters and sorts in the address without a server round trip, so its items read the address as it is now. */
export function FactsDownloadItems() {
  const sp = useSearchParams();
  const query = new URLSearchParams(FACTS_PARAMS.flatMap((k) => (sp.get(k) ? [[k, sp.get(k)!] as [string, string]] : [])));
  return <LibraryDownloadItems tab="facts" query={query} />;
}
