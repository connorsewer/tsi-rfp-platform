import { FileOutput } from "lucide-react";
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
