"use client";

import { Check } from "lucide-react";
import { Fragment } from "react";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { useHeld, useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { bandLine, doubtTip, isNumberToken } from "@/lib/ingest/passages/scan-bands";

type Scan = NonNullable<RequirementView["scan"]>;

/** A token without the punctuation around it, so "$10,000." matches the engine's "$10,000". */
const core = (t: string) => t.replace(/^[^\p{L}\p{N}$%]+|[^\p{L}\p{N}$%]+$/gu, "");

/** The words the engine doubted (lowest sureness wins) and which of a row's tokens to highlight. */
function marks(text: string, scan: Scan): Array<{ part: string; tip: string | null }> {
  const doubted = new Map<string, number>();
  for (const d of scan.doubtful) doubted.set(core(d.word), Math.min(doubted.get(core(d.word)) ?? 100, d.conf));
  return text.split(/(\s+)/).map((part) => {
    if (!part.trim()) return { part, tip: null };
    const word = core(part);
    const conf = doubted.get(word);
    if (conf != null) return { part, tip: doubtTip(word, conf) };
    // Every number is highlighted whatever the engine thought of it: a wrong one is the costliest misread.
    if (isNumberToken(part)) return { part, tip: `Read as “${word}”, a number: check it against the page` };
    return { part, tip: null };
  });
}

/** Whether a scanned row's words have anything to highlight. */
export const hasHighlights = (text: string, scan: Scan | null) => !!scan && marks(text, scan).some((m) => m.tip);

/**
 * Parsing step 4 (design C2): a scanned row's words with the doubtful ones and every number highlighted, each with its tip.
 * A highlight is a fill, never an underline (underline means a link or a tooltip).
 */
export function ScannedWords({ text, scan, className }: { text: string; scan: Scan; className?: string }) {
  return (
    <p className={className}>
      {marks(text, scan).map((m, i) =>
        m.tip ? (
          <Tooltip key={i}>
            <TooltipTrigger render={<mark tabIndex={0} className="rounded-[2px] bg-gov-unverified-bg px-0.5 text-foreground outline-none focus-visible:focus-ring" />}>{m.part}</TooltipTrigger>
            <TooltipContent className="text-meta">{m.tip}</TooltipContent>
          </Tooltip>
        ) : (
          <Fragment key={i}>{m.part}</Fragment>
        ),
      )}
    </p>
  );
}

/** One line under the words: how they were read, and what the highlights mean. */
export function ScanLegend({ text, scan }: { text: string; scan: Scan }) {
  return (
    <p className="max-w-measure text-meta text-muted-foreground">
      {scan.source === "picture" && scan.confidence != null ? `Read from a scan: ${bandLine(scan.confidence)}.` : "Read from a scan’s own text, which doesn’t say how well it matches the page."}
      {hasHighlights(text, scan) ? " Highlighted words: check them against the page; every number is highlighted." : ""}
    </p>
  );
}

/**
 * Design C3: a person's word that the words match the page, beside the crop. An outline button that never greys out; it is held for
 * Undo (six seconds, a toast), so taking it back writes nothing. It records the actor in the activity, so it carries no "Records as".
 * Correcting the words with Edit counts as checking them.
 */
export function WordsCheck({ rfpId, row, confirm }: { rfpId: string; row: RequirementView; confirm?: (rfp_id: string, formData: FormData) => Promise<GateActionResult> }) {
  const { hold } = useUndo();
  const key = `words:${row.id}`;
  const held = useHeld(key);
  const scan = row.scan;
  if (!scan) return null;
  if (held) {
    return (
      <p className="flex items-center gap-1 text-meta">
        <Check aria-hidden className="size-3.5 shrink-0" />
        Words checked against the page, under your name
      </p>
    );
  }
  if (!scan.open) {
    return (
      <p className="flex items-center gap-1 text-meta text-muted-foreground">
        <Check aria-hidden className="size-3.5 shrink-0" />
        Words checked against the page
      </p>
    );
  }
  if (!confirm) return <p className="text-meta text-muted-foreground">The words aren&rsquo;t checked against the page yet. Only writers check them.</p>;
  const press = () => {
    const fd = new FormData();
    fd.set("requirement_ids", row.id);
    hold({
      key,
      message: `Checked the words of ${row.label} against the scan`,
      back: `${window.location.pathname}${window.location.search}`,
      commit: () => confirm(rfpId, fd),
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" size="sm" variant="outline" onClick={press}>
        Words match the page
      </Button>
      <span className="text-meta text-muted-foreground">Correcting the words counts as checking them.</span>
    </div>
  );
}
