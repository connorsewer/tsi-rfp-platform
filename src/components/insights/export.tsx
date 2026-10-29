"use client";

import { Download } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ChoiceList } from "@/components/tsi/choice-list";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Part = "summary" | "rows";

const exportHref = (view: string, part: string) => `/insights/export?view=${encodeURIComponent(view)}&part=${encodeURIComponent(part)}`;

/** Starts a file download without leaving the page. */
function download(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = "";
  a.click();
}

/**
 * Insights › Export (D-327): the view's one header act. It asks one question, a summary of the cards or every RFP
 * behind them, and downloads an Excel file built on the server. Nothing is chosen for the person; Download with no
 * choice says so instead of being disabled (DESIGN rule 7).
 */
export function InsightsExport({ view, viewLabel }: { view: string; viewLabel: string }) {
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState<Part | "">("");
  const titleId = useId();
  const go = () => {
    if (!part) return toast("Choose what to download.");
    download(exportHref(view, part));
    setOpen(false);
  };
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Download aria-hidden />
        Export
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle id={titleId}>Export {viewLabel}</DialogTitle>
            <DialogDescription>All time · all companies</DialogDescription>
          </DialogHeader>
          <ChoiceList
            labelledBy={titleId}
            value={part}
            onValueChange={setPart}
            choices={[
              { value: "summary", label: "Summary (Excel file)", hint: "One sheet for each card, and one sheet that says how each number was counted." },
              { value: "rows", label: "Every RFP behind the numbers (Excel file)", hint: "One row for each RFP: stage, dates, writer, value and outcome." },
            ]}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={go}>Download</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A card's own Download (D-327): its rows as one Excel sheet. With nothing to download it says so, never disabled. */
export function CardDownload({ view, card, title, empty = false }: { view: string; card: string; title: string; empty?: boolean }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={`Download ${title} as an Excel file`}
      onClick={() => (empty ? toast(`Nothing to download: ${title} has no rows yet.`) : download(exportHref(view, card)))}
    >
      <Download aria-hidden />
      Download
    </Button>
  );
}
