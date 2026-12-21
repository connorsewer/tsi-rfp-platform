"use client";

import { scrollByCode } from "@/components/ui/scroll-by-code";
import { ChevronDown } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useShowEvidence } from "@/components/shell/right-dock";
import { label as wordFor } from "@/components/rfp/labels";
import type { PageEvidence } from "@/lib/evidence/load";
import type { FileReadView, RequirementView } from "@/lib/extract/requirements-view";
import type { PassageMark, SourcePages } from "@/lib/extract/source-pages";
import { cn } from "@/lib/utils";
import { PageTurn } from "./page-turn";
import { ACTIVE_CLASS, MarkLegend, PdfPage, TEXT_MARK_CLASS, paintOf, usePdf, type Overlay, type Paint } from "./pdf-page";

/**
 * D-196: the RFP beside its requirements list. On a wide page the file's page sits
 * to the right of the list; selecting a row turns to its passage and outlines it, and selecting a
 * passage selects its row. Narrower (Ask docked, a phone), the open row shows a crop of its page,
 * and "See the whole page" opens it in the Evidence tab. Word, Excel and text files show their
 * passages in order.
 */

const sources = new Map<string, Promise<SourcePages | null>>();

/** A file's passages and where they sit; `stamp` (the file's latest read) refetches after a new read. */
function useSource(rfpId: string, file: string | null, stamp: string | undefined): SourcePages | null {
  const [state, setState] = useState<{ key: string; src: SourcePages | null } | null>(null);
  const key = file ? `${rfpId}/${file}@${stamp ?? ""}` : null;
  useEffect(() => {
    if (!key || !file) return;
    let live = true;
    let loading = sources.get(key);
    if (!loading) {
      loading = fetch(`/rfps/${encodeURIComponent(rfpId)}/requirements/passages/${encodeURIComponent(file)}`, { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<SourcePages>) : null));
      sources.set(key, loading);
      loading.catch(() => sources.delete(key));
    }
    loading.then(
      (src) => live && setState({ key, src }),
      () => live && setState({ key, src: null }),
    );
    return () => {
      live = false;
    };
  }, [rfpId, file, key]);
  return state?.key === key ? state.src : null;
}

/** The width an element has to fill; 0 while it is hidden, so nothing is drawn for a pane not shown. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const KIND_MARK: Record<string, PassageMark> = { question: "question", instruction: "instruction", boilerplate: "boilerplate", heading: "heading" };

const MARK_WORD: Record<PassageMark, string> = { question: "question", instruction: "instruction", boilerplate: "boilerplate", heading: "heading", confirm: "confirm its type", unlisted: "not in the list", unread: "not read yet" };

/** Each passage as the page shows it: the kind of the row it is in now (people's corrections included), or why it isn't listed. */
function overlaysOf(src: SourcePages, rows: ReadonlyMap<string, RequirementView>): Overlay[] {
  return src.passages.map((p) => {
    const r = p.row ? rows.get(p.row) : undefined;
    const mark: PassageMark = r ? (r.reads_differ ? "confirm" : (KIND_MARK[r.kind] ?? "boilerplate")) : p.mark === "unread" ? "unread" : "unlisted";
    const says = r ? `${r.label}: ${r.reads_differ ? "confirm its type" : wordFor(r.kind).toLowerCase()}` : mark === "unread" ? "Not read yet" : "Not in the list";
    return { id: p.id, mark, boxes: p.boxes, row: r ? r.id : null, says, name: p.words ? `${says}, ${p.words}` : says };
  });
}

/** The same, from the marks the server gave, where the list itself isn't on hand (the Evidence tab). */
function overlaysFromSource(src: SourcePages): Overlay[] {
  return src.passages.map((p) => {
    const says = p.row ? `${p.label ?? "Row"}: ${MARK_WORD[p.mark]}` : p.mark === "unread" ? "Not read yet" : "Not in the list";
    return { id: p.id, mark: p.mark, boxes: p.boxes, row: p.row, says, name: p.words ? `${says}, ${p.words}` : says };
  });
}

/** The page a row's words start on, when its file has pages. */
function pageOf(src: SourcePages | null, row: RequirementView | null): number | null {
  if (!src || !row) return null;
  const first = new Set(row.passages);
  for (const p of src.passages) if (first.has(p.id) && p.page) return p.page;
  return null;
}

const fileUrl = (rfpId: string, file: string) => `/rfps/${encodeURIComponent(rfpId)}/requirements/file/${encodeURIComponent(file)}`;

/** A file without pages: its passages in order, marked the same way, each selecting its row. */
function TextPassages({ src, overlays, active, onPick, picked, onPaint }: { src: SourcePages; overlays: Overlay[]; active: ReadonlySet<string>; onPick?: (row: string) => void; picked?: ReadonlySet<string>; onPaint?: (paint: Paint) => void }) {
  const text = new Map(src.passages.map((p) => [p.id, p] as const));
  return (
    <ol className="flex flex-col gap-1">
      {overlays.map((o) => {
        const p = text.get(o.id)!;
        const row = o.row;
        const body = (
          <>
            <span className="mr-2 text-meta text-tertiary">{p.where}</span>
            {p.text}
          </>
        );
        const look = cn("block w-full rounded-[2px] px-2 py-1 text-left text-table text-pretty", TEXT_MARK_CLASS[o.mark], o.mark === "unlisted" && "text-muted-foreground", picked?.has(o.id) && "bg-selection", active.has(o.id) && ACTIVE_CLASS);
        return (
          <li key={o.id} data-passage={o.id} data-label={o.says}>
            {row && onPick ? (
              <button type="button" aria-pressed={active.has(o.id)} onClick={(e) => {
                const paint = onPaint ? paintOf(e, row) : null;
                if (paint) {
                  // Shift would also stretch the page's text selection over the run.
                  window.getSelection()?.removeAllRanges();
                  onPaint!(paint);
                } else onPick(row);
              }} className={cn(look, "cursor-pointer focus-visible:focus-ring")}>
                {body}
              </button>
            ) : (
              <p className={look}>{body}</p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Wide pages only (the page panel at 64rem and over): the file's page beside the list. */
/** D-412: a form linked to its pages in one of the RFP's PDFs, with the words of its state. */
export interface PagedForm {
  id: string;
  name: string;
  words: string;
  package_item_id: string;
  from_page: number;
  to_page: number;
}

/** The band over a page that holds a form: what it is, where it stands, and the way to its row. */
function FormBand({ form, onForm }: { form: PagedForm; onForm?: (id: string) => void }) {
  return (
    <div role="note" className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border bg-blue-soft px-3 py-1.5 text-table text-blue-text">
      <p className="flex min-w-0 flex-1 gap-1 whitespace-nowrap">
        <span className="shrink-0 font-semibold">This is a form</span>
        <span aria-hidden>·</span>
        <span className="min-w-0 truncate">{form.name}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{form.words}</span>
      </p>
      {onForm && (
        <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onForm(form.id)}>
          Show the form
        </Button>
      )}
    </div>
  );
}

export function SourcePane({
  rfpId,
  files,
  rows,
  active,
  onPick,
  only,
  onFile,
  picked,
  onPaint,
  forms,
  onForm,
}: {
  rfpId: string;
  files: FileReadView[];
  rows: RequirementView[];
  active: RequirementView | null;
  onPick: (row: string) => void;
  /** The rows picked for the bar; their passages show picked. */
  picked?: ReadonlySet<string>;
  /** Writers only: picking passages on the page picks their rows in the list. */
  onPaint?: (paint: Paint) => void;
  /** The one file the list is narrowed to: its pages show. */
  only?: string | null;
  /** A file picked here; the list follows it while it is narrowed to one file. */
  onFile?: (file: string) => void;
  /** D-412: the forms linked to their pages, so a page that holds one says so. */
  forms?: PagedForm[];
  /** Show the form on Forms and exhibits. */
  onForm?: (id: string) => void;
}) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  // A person turning pages or picking a file holds until the selection, or the one file the list shows, moves.
  const [held, setHeld] = useState<{ for: string | null; only: string | null; file: string; page: number } | null>(null);
  const own = held && held.for === (active?.id ?? null) && held.only === (only ?? null) ? held : null;
  // Once the selection moves, the held page is let go, so selecting the row again turns back to its words.
  if (held && !own) setHeld(null);
  const shown = (id: string | null | undefined): id is string => !!id && files.some((f) => f.package_item_id === id);
  const mine = active?.file;
  const fileId = own?.file ?? (shown(only) ? only : shown(mine) ? mine : (files[0]?.package_item_id ?? null));
  const file = files.find((f) => f.package_item_id === fileId) ?? null;
  const src = useSource(rfpId, width > 0 ? fileId : null, file?.read_at);
  const overlays = useMemo(() => (src ? overlaysOf(src, byId) : []), [src, byId]);
  const pdf = usePdf(width > 0 && src?.shape === "pdf" && fileId ? fileUrl(rfpId, fileId) : null);
  const page = own?.page ?? pageOf(src, active) ?? 1;
  const lit = useMemo(() => new Set(active?.passages ?? []), [active]);
  const pickedPassages = useMemo(() => new Set(rows.filter((r) => picked?.has(r.id)).flatMap((r) => r.passages)), [rows, picked]);
  const [drawn, setDrawn] = useState(0);
  const form = src?.shape === "pdf" ? forms?.find((f) => f.package_item_id === fileId && page >= f.from_page && page <= f.to_page) : undefined;

  // The selected row's words come into view once the page is drawn.
  const first = active?.passages[0];
  useEffect(() => {
    if (!first) return;
    const el = scroller.current?.querySelector(`[data-passage="${CSS.escape(first)}"]`);
    // By code, so the RFP header does not fold when the page turns itself (only a person's scroll folds it).
    if (el) scrollByCode(scroller.current, () => el.scrollIntoView({ block: "center", behavior: "smooth" }));
  }, [first, page, drawn, src]);

  const hold = (next: { file?: string; page?: number }) => setHeld({ for: active?.id ?? null, only: only ?? null, file: next.file ?? fileId ?? "", page: next.page ?? (next.file ? 1 : page) });

  if (!files.length) return null;
  return (
    <aside aria-label="The RFP's pages" className="hidden min-h-0 w-[46%] max-w-[880px] shrink-0 flex-col border-t border-l border-border bg-paper @5xl/page:flex">
      {/* D-206: the buyer's file is paper, a white sheet on the paper canvas under a slim toolbar. */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        {files.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "min-w-0 font-semibold")}>
              <span className="truncate">{file?.name}</span>
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-48">
              {files.map((f) => (
                <DropdownMenuItem key={f.package_item_id} onClick={() => (hold({ file: f.package_item_id }), onFile?.(f.package_item_id))}>
                  {f.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="min-w-0 truncate text-table font-semibold">{file?.name}</span>
        )}
        <span className="ml-auto" />
        {src?.shape === "pdf" && <PageTurn page={page} pages={pdf.doc?.numPages ?? src.pages} onPage={(n) => hold({ page: n })} />}
      </div>
      <MarkLegend className="shrink-0 border-b border-border bg-surface px-3 py-1.5" text={src?.shape === "text"} picking={!!onPaint} />
      {onPaint && !picked?.size && (
        <p className="shrink-0 border-b border-border bg-surface px-3 py-1.5 text-meta text-muted-foreground">
          {src?.shape === "pdf" ? "Drag a box over passages, Ctrl-click one, or Shift-click to select a run. Selected rows show in the list." : "Ctrl-click a passage, or Shift-click to select a run. Selected rows show in the list."}
        </p>
      )}
      {form && <FormBand form={form} onForm={onForm} />}
      {/* The bar's room is kept whether the page runs past the pane or not: the page is drawn to the width left, and a
          bar that came and went would change that width, draw the page again at the other size, and so on, flickering. */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto p-3 scrollbar-gutter-stable">
        <div ref={frame} className="w-full">
          {pdf.error ? (
            <p className="text-table text-muted-foreground">{pdf.error}</p>
          ) : src?.shape === "text" ? (
            <TextPassages src={src} overlays={overlays} active={lit} onPick={onPick} picked={pickedPassages} onPaint={onPaint} />
          ) : pdf.doc ? (
            <div className="shadow-sm">
              <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays} active={lit} onPick={onPick} picked={pickedPassages} onPaint={onPaint} onDrawn={() => setDrawn((n) => n + 1)} label={`${file?.name ?? "The file"}, page ${page}`} />
            </div>
          ) : (
            <p className="text-meta text-muted-foreground">Opening {file?.name}…</p>
          )}
        </div>
      </div>
    </aside>
  );
}

/**
 * Narrow pages (Ask docked, a phone): the open row's words on their page, cropped and zoomed to the
 * column, with "See the whole page" opening the page in the Evidence tab (a phone's bottom drawer).
 */
export function PassageCrop({ rfpId, row, files, rows }: { rfpId: string; row: RequirementView; files: FileReadView[]; rows: RequirementView[] }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const showEvidence = useShowEvidence();
  const file = files.find((f) => f.package_item_id === row.file) ?? null;
  const src = useSource(rfpId, width > 0 && file ? file.package_item_id : null, file?.read_at);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  const overlays = useMemo(() => (src ? overlaysOf(src, byId) : []), [src, byId]);
  const pdf = usePdf(width > 0 && src?.shape === "pdf" && file ? fileUrl(rfpId, file.package_item_id) : null);
  const lit = useMemo(() => new Set(row.passages), [row]);
  const page = pageOf(src, row);
  if (!file || !row.passages.length || row.passage_gone) return null;

  const boxes = src?.passages.filter((p) => lit.has(p.id)).flatMap((p) => p.boxes.filter((b) => b[0] === page)) ?? [];
  const crop: [number, number, number, number] | undefined = boxes.length
    ? [Math.min(...boxes.map((b) => b[1])), Math.min(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3])), Math.max(...boxes.map((b) => b[4]))]
    : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1.5 @5xl/page:hidden">
      <h3 className="flex min-w-0 items-baseline gap-2 text-meta font-semibold text-muted-foreground">
        <span className="shrink-0">On the RFP&rsquo;s page</span>
        <span className="min-w-0 truncate font-normal text-tertiary">
          {file.name}
          {page ? `, page ${page}` : ""}
        </span>
        {row.scan && <span className="shrink-0 font-normal text-muted-foreground">Scanned page</span>}
      </h3>
      {/* A passage wider than the column scrolls sideways in its own box, at a size that reads. */}
      <div ref={frame} className="w-full overflow-x-auto rounded-sm border border-border">
        {src?.shape === "text" ? (
          <div className="p-2">
            <TextPassages src={{ ...src, passages: src.passages.filter((p) => lit.has(p.id)) }} overlays={overlays.filter((o) => lit.has(o.id))} active={new Set()} />
          </div>
        ) : pdf.doc && page && crop ? (
          <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays.filter((o) => lit.has(o.id))} active={lit} crop={crop} label={`${row.label} on ${file.name}, page ${page}`} />
        ) : (
          <p className="p-2 text-meta text-muted-foreground">{pdf.error ?? `Opening ${file.name}…`}</p>
        )}
      </div>
      {src?.shape === "pdf" && page && showEvidence && (
        <Button type="button" size="sm" variant="ghost" className="-ml-2 self-start whitespace-nowrap text-muted-foreground" onClick={() => showEvidence(`page:${file.package_item_id}:${page}`)}>
          See the whole page
        </Button>
      )}
    </div>
  );
}

let opens = 0;

/**
 * The Evidence tab's page of an RFP's PDF ("See the whole page"): the whole page with its passages
 * marked, turned to the open row's words; pressing a passage opens its row in the list.
 */
export function PageEvidenceView({ data }: { data: PageEvidence }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const [req, setReq] = useQueryState("req", parseAsString);
  // Each opening reads the marks afresh, so kinds settled since show as they are now.
  const [stamp] = useState(() => String(++opens));
  const src = useSource(data.rfp_id, data.package_item_id, stamp);
  const overlays = useMemo(() => (src ? overlaysFromSource(src) : []), [src]);
  const pdf = usePdf(src?.shape === "pdf" ? fileUrl(data.rfp_id, data.package_item_id) : null);
  const lit = useMemo(() => new Set(src?.passages.filter((p) => p.row && p.row === req).map((p) => p.id) ?? []), [src, req]);
  // A page a person turns to holds until the open row changes; otherwise the open row's page, or the one asked for.
  const [held, setHeld] = useState<{ for: string | null; page: number } | null>(null);
  const rowPage = src?.passages.find((p) => lit.has(p.id) && p.page)?.page ?? null;
  const page = held && held.for === req ? held.page : (rowPage ?? held?.page ?? data.page);
  const pick = (row: string) => void setReq(row);

  return (
    <div className="flex min-w-0 flex-col gap-2 p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 truncate text-body font-semibold">{data.file_name}</p>
        <span className="ml-auto" />
        {src && <PageTurn page={page} pages={pdf.doc?.numPages ?? src.pages} onPage={(n) => setHeld({ for: req, page: n })} />}
      </div>
      <MarkLegend />
      <div ref={frame} className="w-full">
        {pdf.doc && width > 0 ? (
          <div className="shadow-sm">
            <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays} active={lit} onPick={pick} label={`${data.file_name}, page ${page}`} />
          </div>
        ) : (
          <p className="text-meta text-muted-foreground">{pdf.error ?? (src === null ? `Opening ${data.file_name}…` : "")}</p>
        )}
      </div>
    </div>
  );
}
