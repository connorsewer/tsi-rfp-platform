"use client";

import { Download } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ChoiceList } from "@/components/tsi/choice-list";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Part = "summary" | "rows";

/** The file follows the filter row (D-327): its choices are copied from the page's own URL, and the server reads them as the page does. */
function exportHref(view: string, part: string, search: URLSearchParams): string {
  const q = new URLSearchParams({ view, part });
  for (const k of ["period", "company", "writer"]) {
    const v = search.get(k);
    if (v) q.set(k, v);
  }
  return `/insights/export?${q.toString()}`;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Fetches the file first, so a refusal or a lapsed sign-in becomes a sentence on the page, never a page of HTML
 * saved under an Excel name. Resolves to an error sentence, or null once the download has started.
 */
async function download(href: string): Promise<string | null> {
  try {
    const res = await fetch(href, { credentials: "same-origin" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith(XLSX)) {
      return res.status === 401 || res.redirected ? "Your sign-in ended. Sign in again, then export." : (await res.text().catch(() => "")).slice(0, 200) || "The file could not be made. Try again.";
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name ? decodeURIComponent(name) : "Signet Insights.xlsx";
    a.click();
    URL.revokeObjectURL(url);
    return null;
  } catch {
    return "The file could not be downloaded. Check your connection and try again.";
  }
}

/**
 * Insights › Export (D-327): the view's one header act. It asks one question, a summary of the cards or every RFP
 * behind them, and downloads an Excel file built on the server. Nothing is chosen for the person; Download with no
 * choice says so beside the button and moves focus to the choices (DESIGN rule 7, patterns/buttons.md).
 */
export function InsightsExport({ view, viewLabel, filterWords }: { view: string; viewLabel: string; /** "Last 12 months · UAS": what the file is filtered to. */ filterWords: string }) {
  const search = useSearchParams();
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState<Part | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const titleId = useId();
  const choices = useRef<HTMLDivElement>(null);
  const go = async () => {
    if (!part) {
      setError("Choose what to download.");
      choices.current?.querySelector<HTMLElement>("[role=radio]")?.focus();
      return;
    }
    setPending(true);
    const failed = await download(exportHref(view, part, search));
    setPending(false);
    if (failed) return setError(failed);
    setOpen(false);
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Download aria-hidden />
        Export
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle id={titleId}>Export {viewLabel}</DialogTitle>
            <DialogDescription>{filterWords}</DialogDescription>
          </DialogHeader>
          <div ref={choices} aria-invalid={error === "Choose what to download." || undefined}>
            <ChoiceList
              labelledBy={titleId}
              value={part}
              onValueChange={(v) => {
                setPart(v);
                setError(null);
              }}
              choices={[
                { value: "summary", label: "Summary (Excel file)", hint: "One sheet for each card, and one sheet that says how each number was counted." },
                { value: "rows", label: "Every RFP behind the numbers (Excel file)", hint: "One row for each RFP: stage, deadline, deal owner, writers, value and result." },
              ]}
            />
          </div>
          {error && <FormError>{error}</FormError>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button pending={pending} onClick={() => void go()}>
              Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A card's own Download (D-327): its rows as one Excel sheet. Drawn only on a card that has rows. */
export function CardDownload({ view, card, title }: { view: string; card: string; title: string }) {
  const search = useSearchParams();
  const [pending, setPending] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      pending={pending}
      aria-label={`Download ${title} as an Excel file`}
      onClick={async () => {
        setPending(true);
        const failed = await download(exportHref(view, card, search));
        setPending(false);
        if (failed) toast.error(failed);
      }}
    >
      <Download aria-hidden />
      Download
    </Button>
  );
}
