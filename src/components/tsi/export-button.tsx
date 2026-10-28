"use client";

import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * One Export button (X-9, PR 6b): a bordered small button with the download icon, at the end of a toolbar or in the RFP
 * header, never mid-row. Narrow, it says "Export" beside the icon. What it exports is in its accessible name: the rows
 * shown, not the whole table. It is never disabled (DESIGN rule 7): with no rows shown it says so instead. On touch it
 * is 44 px tall (rule 11). A page with more than one export (the Library's CSV and Markdown) keeps them in its More.
 */
export function ExportButton({ onClick, shown, noun }: { onClick: () => void; shown: number; noun: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="pointer-coarse:h-11"
      onClick={() => (shown === 0 ? toast(`Nothing to export: no ${noun} are shown.`) : onClick())}
    >
      <Download aria-hidden />
      <span className="@max-2xl:hidden">Export CSV</span>
      <span className="@2xl:hidden">Export</span>
      <span className="sr-only">
        {" "}
        of the {shown} {noun} shown
      </span>
    </Button>
  );
}
