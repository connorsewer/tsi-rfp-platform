"use client";

import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import type { PassageMark } from "@/lib/extract/source-pages";
import { cn } from "@/lib/utils";

/**
 * Parsing step 3 (D-196): one page of an RFP's PDF drawn in the browser, with the passages the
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
}

/** How each kind reads on the page; furniture and passages not read yet stay untinted. */
export const MARK_CLASS: Record<PassageMark, string> = {
  question: "bg-activity/12",
  instruction: "bg-muted-foreground/10",
  boilerplate: "outline-1 outline-dashed outline-border",
  heading: "shadow-[inset_3px_0_0_var(--border)]",
  confirm: "bg-gov-unverified-bg/70 outline-[1.5px] outline-solid outline-gov-unverified-border",
  unlisted: "",
  unread: "outline-1 outline-solid outline-attention/60",
};

/** The most a crop zooms in, so a short line doesn't fill the column with a few huge words. */
const MAX_CROP_SCALE = 2.5;
/** The least: a phone's column is narrower than a page's lines, and the words must stay readable, so a wide passage scrolls sideways in its box. */
const MIN_CROP_SCALE = 1.25;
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

  useEffect(() => {
    if (width <= 0) return;
    let live = true;
    let task: { cancel: () => void } | null = null;
    void doc.getPage(page).then(async (pg) => {
      if (!live || !canvas.current) return;
      const unit = pg.getViewport({ scale: 1 });
      const scale = crop ? Math.max(MIN_CROP_SCALE, Math.min(MAX_CROP_SCALE, width / (crop[2] - crop[0] + 2 * CROP_PAD))) : width / unit.width;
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
      setView({ vp, key: `${page}|${width}|${crop?.join(",") ?? ""}` });
      onDrawn?.();
      await t.promise.catch(() => undefined);
    });
    return () => {
      live = false;
      task?.cancel();
    };
    // `crop` is compared by value through cropKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      role="img"
      aria-label={label}
      className="relative overflow-hidden bg-white"
      style={shift ? { width: Math.max(width, Math.ceil(shift.width)), height: shift.height } : vp ? { width: vp.width, height: vp.height } : { width, aspectRatio: "8.5 / 11" }}
    >
      <div className="absolute top-0 left-0" style={shift ? { transform: `translate(${-shift.left}px, ${-shift.top}px)` } : undefined}>
        <canvas ref={canvas} className="block" />
        {vp &&
          overlays.flatMap((o) =>
            o.boxes
              .filter((b) => b[0] === page)
              .map((b, i) => {
                const r = rect([b[1], b[2], b[3], b[4]]);
                if (!r) return null;
                const on = active.has(o.id);
                const row = o.row;
                return (
                  <div
                    key={`${o.id}-${i}`}
                    data-passage={o.id}
                    data-label={o.says}
                    onClick={row && onPick ? () => onPick(row) : undefined}
                    className={cn("absolute rounded-[2px] mix-blend-multiply", MARK_CLASS[o.mark], row && onPick && "cursor-pointer", on && "outline-2 outline-offset-1 outline-solid outline-activity")}
                    style={{ left: r.left - 2, top: r.top - 1, width: r.width + 4, height: r.height + 2 }}
                  />
                );
              }),
          )}
      </div>
    </div>
  );
}
