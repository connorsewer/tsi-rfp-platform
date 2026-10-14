"use client";

import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { PassageMark } from "@/lib/extract/source-pages";
import { Tip } from "@/components/tsi/tip";
import { cn } from "@/lib/utils";

/**
 * D-196: one page of an RFP's PDF drawn in the browser, with the passages the
 * reader found tinted by what each became, so a person checks the list against the RFP's own page.
 * pdf.js runs in a worker; nothing in the file runs as script (no annotations, no forms, and the page CSP allows no eval).
 */

// The legacy build: the modern one calls JavaScript some current browsers lack (Map.getOrInsertComputed).
let lib: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;
function pdfjs() {
  lib ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => {
    m.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
    return m;
  });
  return lib;
}

const docs = new Map<string, Promise<PDFDocumentProxy>>();

/** The file's PDF, loaded once per page visit. Null while it loads; an error sentence if it can't be drawn. */
export function usePdf(url: string | null): { doc: PDFDocumentProxy | null; error: string | null } {
  const [state, setState] = useState<{ url: string | null; doc: PDFDocumentProxy | null; error: string | null }>({ url: null, doc: null, error: null });
  useEffect(() => {
    if (!url) return;
    let live = true;
    let loading = docs.get(url);
    if (!loading) {
      loading = pdfjs().then((m) => m.getDocument({ url, enableXfa: false, disableAutoFetch: true }).promise);
      docs.set(url, loading);
      loading.catch(() => docs.delete(url));
    }
    loading.then(
      (doc) => live && setState({ url, doc, error: null }),
      () => live && setState({ url, doc: null, error: "This file's pages can't be shown here. Open it from Files." }),
    );
    return () => {
      live = false;
    };
  }, [url]);
  return state.url === url ? { doc: state.doc, error: state.error } : { doc: null, error: null };
}

/** A passage on the page: its boxes ([page, x0, y0, x1, y1] in PDF space), what it became, and its row. */
export interface Overlay {
  id: string;
  mark: PassageMark;
  boxes: Array<[number, number, number, number, number]>;
  row: string | null;
  /** What it is, in words: the row's label and kind, or why it isn't in the list. */
  says: string;
  /** The passage's name for a screen reader: what it is and its first words. */
  name: string;
}

/**
 * How each kind reads on the page, in its identity hue (D-206: Question violet, Instruction cyan,
 * Boilerplate and Heading slate, as on the table), each with its own edge (solid, underline, dashed,
 * left bar) so the marks still part in grayscale. On the white page the light theme's values hold
 * whatever the theme. Blue is kept for the selected passage; amber is the kind a person confirms.
 * Passages not in the list stay untinted.
 */
export const MARK_CLASS: Record<PassageMark, string> = {
  question: "bg-[oklch(0.62_0.13_290/0.16)] outline-1 outline-solid outline-[oklch(0.47_0.13_290/0.75)]",
  instruction: "bg-[oklch(0.62_0.11_225/0.16)] shadow-[inset_0_-1.5px_0_oklch(0.47_0.09_225)]",
  boilerplate: "outline-1 outline-dashed outline-[oklch(0.47_0.03_257/0.75)]",
  heading: "shadow-[inset_3px_0_0_oklch(0.47_0.03_257)]",
  confirm: "bg-[oklch(0.85_0.09_80/0.45)] outline-[1.5px] outline-solid outline-[oklch(0.62_0.13_75)]",
  unlisted: "",
  unread: "outline-1 outline-dotted outline-black/70",
};

/** The same marks on a file without pages, drawn on the app's own surface, so in the theme's tints. */
export const TEXT_MARK_CLASS: Record<PassageMark, string> = {
  question: "bg-id-violet-bg outline-1 outline-solid outline-id-violet-dot",
  instruction: "bg-id-cyan-bg shadow-[inset_0_-1.5px_0_var(--id-cyan-dot)]",
  boilerplate: "outline-1 outline-dashed outline-id-slate-dot",
  heading: "shadow-[inset_3px_0_0_var(--id-slate-dot)]",
  confirm: "bg-gov-unverified-bg outline-[1.5px] outline-solid outline-gov-unverified-border",
  unlisted: "",
  unread: "outline-1 outline-dotted outline-foreground/70",
};

/** The selected passage: the one blue mark. */
export const ACTIVE_CLASS = "outline-2 outline-offset-1 outline-solid outline-activity";

/** What each mark means, for the legend beside a page. */
export const MARK_WORDS: Array<[PassageMark, string]> = [
  ["question", "Question"],
  ["instruction", "Instruction"],
  ["boilerplate", "Boilerplate"],
  ["heading", "Heading"],
  ["confirm", "Confirm kind"],
  ["unlisted", "Not listed"],
  ["unread", "Not read yet"],
];

/** The marks in words, wrapping to the width it has. */
export function MarkLegend({ className, text }: { className?: string; text?: boolean }) {
  const marks = text ? TEXT_MARK_CLASS : MARK_CLASS;
  return (
    <ul aria-label="What the marks mean" className={cn("flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted-foreground", className)}>
      {[...MARK_WORDS, ["selected", "Selected"] as const].map(([mark, word]) => (
        <li key={mark} className="flex items-center gap-1.5">
          {/* Each swatch on a scrap of white page, as the marks are drawn. */}
          <span aria-hidden className={cn("inline-flex rounded-[2px] p-0.5 ring-1 ring-border", !text && "bg-white")}>
            <span className={cn("inline-block h-2.5 w-3.5 rounded-[2px]", !text && "mix-blend-multiply", mark === "selected" ? ACTIVE_CLASS : marks[mark])} />
          </span>
          {word}
        </li>
      ))}
    </ul>
  );
}

/** The most a crop zooms in, so a short line doesn't fill the column with a few huge words. */
const MAX_CROP_SCALE = 2.5;
/** The least: the page's own size, so a crop fits a phone's column and scrolls sideways only where a line is wider than that. */
const MIN_CROP_SCALE = 1;
const CROP_PAD = 10;

export function PdfPage({
  doc,
  page,
  width,
  overlays,
  active,
  onPick,
  crop,
  label,
  onDrawn,
}: {
  doc: PDFDocumentProxy;
  page: number;
  /** CSS pixels the page (or the crop) fills. */
  width: number;
  overlays: Overlay[];
  /** The passages of the selected row, outlined. */
  active: ReadonlySet<string>;
  onPick?: (row: string) => void;
  /** Show only this part of the page ([x0, y0, x1, y1] in PDF space), zoomed to the width. */
  crop?: [number, number, number, number];
  label: string;
  /** After the page is laid out, so the selected passage can be scrolled into view. */
  onDrawn?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<{ vp: PageViewport; key: string } | null>(null);
  const cropKey = crop?.join(",") ?? "";
  const key = `${page}|${width}|${cropKey}`;

  const drawn = useEffectEvent(() => onDrawn?.());

  useEffect(() => {
    if (width <= 0) return;
    // The crop by value: a new array with the same box doesn't draw the page again.
    const box = cropKey ? (cropKey.split(",").map(Number) as [number, number, number, number]) : null;
    let live = true;
    let task: { cancel: () => void } | null = null;
    void doc.getPage(page).then(async (pg) => {
      if (!live || !canvas.current) return;
      const unit = pg.getViewport({ scale: 1 });
      const scale = box ? Math.max(MIN_CROP_SCALE, Math.min(MAX_CROP_SCALE, width / (box[2] - box[0] + 2 * CROP_PAD))) : width / unit.width;
      const vp = pg.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const c = canvas.current;
      c.width = Math.floor(vp.width * dpr);
      c.height = Math.floor(vp.height * dpr);
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
      const { AnnotationMode } = await pdfjs();
      const t = pg.render({ canvas: c, viewport: vp, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0], annotationMode: AnnotationMode.DISABLE });
      task = t;
      setView({ vp, key: `${page}|${width}|${cropKey}` });
      drawn();
      await t.promise.catch(() => undefined);
    });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, page, width, cropKey]);

  const vp = view?.key === key ? view.vp : null;
  const rect = (b: [number, number, number, number]) => {
    if (!vp) return null;
    const [ax, ay] = vp.convertToViewportPoint(b[0], b[1]) as [number, number];
    const [bx, by] = vp.convertToViewportPoint(b[2], b[3]) as [number, number];
    return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  };
  const shift = crop && vp ? rect([crop[0] - CROP_PAD, crop[1] - CROP_PAD, crop[2] + CROP_PAD, crop[3] + CROP_PAD]) : null;

  return (
    <div
      role="group"
      aria-label={label}
      className="relative overflow-hidden bg-white"
      style={shift ? { width: Math.max(width, Math.ceil(shift.width)), height: shift.height } : vp ? { width: vp.width, height: vp.height } : { width, aspectRatio: "8.5 / 11" }}
    >
      <div className="absolute top-0 left-0" style={shift ? { transform: `translate(${-shift.left}px, ${-shift.top}px)` } : undefined}>
        <canvas ref={canvas} aria-hidden className="block" />
        {vp &&
          overlays.flatMap((o) =>
            o.boxes
              .filter((b) => b[0] === page)
              .map((b, i) => {
                const r = rect([b[1], b[2], b[3], b[4]]);
                if (!r) return null;
                const row = o.row;
                const pick = row && onPick ? () => onPick(row) : undefined;
                const props = {
                  "data-passage": o.id,
                  "data-label": o.says,
                  className: cn("absolute rounded-[2px] mix-blend-multiply", MARK_CLASS[o.mark], pick && "cursor-pointer", active.has(o.id) && ACTIVE_CLASS),
                  style: { left: r.left - 2, top: r.top - 1, width: r.width + 4, height: r.height + 2 },
                };
                // A passage in a row is one stop for the keyboard, on its first box; furniture and unread passages stay out of the tab order.
                // Each box says what its passage is on hover, and the button on focus too.
                return (
                  <Tip key={`${o.id}-${i}`} text={o.says}>
                    {pick && i === 0 ? (
                      <button type="button" aria-label={o.name} aria-pressed={active.has(o.id)} onClick={pick} {...props} className={cn(props.className, "focus-visible:focus-ring")} />
                    ) : (
                      <div aria-hidden onClick={pick} {...props} />
                    )}
                  </Tip>
                );
              }),
          )}
      </div>
    </div>
  );
}
