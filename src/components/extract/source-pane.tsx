"use client";

import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { label as wordFor } from "@/components/rfp/labels";
import type { FileReadView, RequirementView } from "@/lib/extract/requirements-view";
import type { PassageMark, SourcePages } from "@/lib/extract/source-pages";
import { cn } from "@/lib/utils";
import { MARK_CLASS, PdfPage, usePdf, type Overlay } from "./pdf-page";

/**
 * Parsing step 3 (D-196): the RFP beside its requirements list. On a wide page the file's page sits
 * to the right of the list; selecting a row turns to its passage and outlines it, and selecting a
 * passage selects its row. Narrower (Ask docked, a phone), the open row shows a crop of its page,
 * with the whole page a press away. Word, Excel and text files show their passages in order.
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

/** Each passage as the page shows it: the kind of the row it is in now (people's corrections included), or why it isn't listed. */
function overlaysOf(src: SourcePages, rows: ReadonlyMap<string, RequirementView>): Overlay[] {
  return src.passages.map((p) => {
    const r = p.row ? rows.get(p.row) : undefined;
    const mark: PassageMark = r ? (r.reads_differ ? "confirm" : (KIND_MARK[r.kind] ?? "boilerplate")) : p.mark === "unread" ? "unread" : "unlisted";
    const says = r ? `${r.label}: ${r.reads_differ ? "confirm its kind" : wordFor(r.kind).toLowerCase()}` : mark === "unread" ? "Not read yet" : "Not in the list";
    return { id: p.id, mark, boxes: p.boxes, row: r ? r.id : null, says };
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

/** The page bar's previous and next. */
function PageTurn({ page, pages, onPage }: { page: number; pages: number | null; onPage: (n: number) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <span className="mr-1 text-meta text-muted-foreground tabular-nums">
        page {page}
        {pages ? ` of ${pages}` : ""}
      </span>
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <ChevronLeft aria-hidden />
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Next page" disabled={!!pages && page >= pages} onClick={() => onPage(page + 1)}>
        <ChevronRight aria-hidden />
      </Button>
    </span>
  );
}

/** A file without pages: its passages in order, tinted the same way, each selecting its row. */
function TextPassages({ src, overlays, active, onPick }: { src: SourcePages; overlays: Overlay[]; active: ReadonlySet<string>; onPick: (row: string) => void }) {
  const text = new Map(src.passages.map((p) => [p.id, p] as const));
  return (
    <ol className="flex flex-col gap-1">
      {overlays.map((o) => {
        const p = text.get(o.id)!;
        const row = o.row;
        return (
          <li
            key={o.id}
            data-passage={o.id}
            data-label={o.says}
            onClick={row ? () => onPick(row) : undefined}
            className={cn("rounded-[2px] px-2 py-1 text-table text-pretty", MARK_CLASS[o.mark], o.mark === "unlisted" && "text-muted-foreground", row && "cursor-pointer", active.has(o.id) && "outline-2 outline-offset-1 outline-solid outline-activity")}
          >
            <span className="mr-2 text-meta text-tertiary">{p.where}</span>
            {p.text}
          </li>
        );
      })}
    </ol>
  );
}

/** Wide pages only (the page panel at 64rem and over): the file's page beside the list. */
export function SourcePane({ rfpId, files, rows, active, onPick }: { rfpId: string; files: FileReadView[]; rows: RequirementView[]; active: RequirementView | null; onPick: (row: string) => void }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  // A person turning pages or picking a file holds until the selection moves.
  const [held, setHeld] = useState<{ for: string | null; file: string; page: number } | null>(null);
  const own = held && held.for === (active?.id ?? null) ? held : null;
  const fileId = own?.file ?? (active?.file && files.some((f) => f.package_item_id === active.file) ? active.file : (files[0]?.package_item_id ?? null));
  const file = files.find((f) => f.package_item_id === fileId) ?? null;
  const src = useSource(rfpId, width > 0 ? fileId : null, file?.read_at);
  const overlays = useMemo(() => (src ? overlaysOf(src, byId) : []), [src, byId]);
  const pdf = usePdf(width > 0 && src?.shape === "pdf" && fileId ? fileUrl(rfpId, fileId) : null);
  const page = own?.page ?? pageOf(src, active) ?? 1;
  const lit = useMemo(() => new Set(active?.passages ?? []), [active]);
  const [drawn, setDrawn] = useState(0);

  // The selected row's words come into view once the page is drawn.
  const first = active?.passages[0];
  useEffect(() => {
    if (!first) return;
    const el = scroller.current?.querySelector(`[data-passage="${CSS.escape(first)}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [first, page, drawn, src]);

  const hold = (next: { file?: string; page?: number }) => setHeld({ for: active?.id ?? null, file: next.file ?? fileId ?? "", page: next.page ?? (next.file ? 1 : page) });

  if (!files.length) return null;
  return (
    <aside aria-label="The RFP's pages" className="hidden min-h-0 w-[46%] max-w-[880px] shrink-0 flex-col border-t border-l border-border bg-muted/40 @5xl/page:flex">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
        {files.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "min-w-0 font-semibold")}>
              <span className="truncate">{file?.name}</span>
              <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-48">
              {files.map((f) => (
                <DropdownMenuItem key={f.package_item_id} onClick={() => hold({ file: f.package_item_id })}>
                  {f.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="min-w-0 truncate text-table font-semibold">{file?.name}</span>
        )}
        <span className="ml-auto" />
        {src?.shape === "pdf" && <PageTurn page={page} pages={src.pages} onPage={(n) => hold({ page: n })} />}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto p-3">
        <div ref={frame} className="w-full">
          {pdf.error ? (
            <p className="text-table text-muted-foreground">{pdf.error}</p>
          ) : src?.shape === "text" ? (
            <TextPassages src={src} overlays={overlays} active={lit} onPick={onPick} />
          ) : pdf.doc ? (
            <div className="shadow-sm">
              <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays} active={lit} onPick={onPick} onDrawn={() => setDrawn((n) => n + 1)} label={`${file?.name ?? "The file"}, page ${page}`} />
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
 * column, with "See the whole page" for the rest of it.
 */
export function PassageCrop({ rfpId, row, files, rows }: { rfpId: string; row: RequirementView; files: FileReadView[]; rows: RequirementView[] }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const file = files.find((f) => f.package_item_id === row.file) ?? null;
  const src = useSource(rfpId, width > 0 && file ? file.package_item_id : null, file?.read_at);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  const overlays = useMemo(() => (src ? overlaysOf(src, byId) : []), [src, byId]);
  const pdf = usePdf(width > 0 && src?.shape === "pdf" && file ? fileUrl(rfpId, file.package_item_id) : null);
  const lit = useMemo(() => new Set(row.passages), [row]);
  const page = pageOf(src, row);
  const [whole, setWhole] = useState(false);
  if (!file || !row.passages.length) return null;

  const boxes = src?.passages.filter((p) => lit.has(p.id)).flatMap((p) => p.boxes.filter((b) => b[0] === page)) ?? [];
  const crop: [number, number, number, number] | undefined = boxes.length
    ? [Math.min(...boxes.map((b) => b[1])), Math.min(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3])), Math.max(...boxes.map((b) => b[4]))]
    : undefined;

  return (
    <div className="flex flex-col gap-1.5 @5xl/page:hidden">
      <h3 className="flex items-baseline gap-2 text-meta font-semibold text-muted-foreground">
        On the RFP&rsquo;s page
        <span className="font-normal text-tertiary">
          {file.name}
          {page ? `, page ${page}` : ""}
        </span>
      </h3>
      {/* A passage wider than the column scrolls sideways in its own box, at a size that reads. */}
      <div ref={frame} className="w-full overflow-x-auto rounded-sm border border-border">
        {src?.shape === "text" ? (
          <div className="p-2">
            <TextPassages src={{ ...src, passages: src.passages.filter((p) => lit.has(p.id)) }} overlays={overlays.filter((o) => lit.has(o.id))} active={new Set()} onPick={() => undefined} />
          </div>
        ) : pdf.doc && page && crop ? (
          <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays.filter((o) => lit.has(o.id))} active={lit} crop={crop} label={`${row.label} on ${file.name}, page ${page}`} />
        ) : (
          <p className="p-2 text-meta text-muted-foreground">{pdf.error ?? `Opening ${file.name}…`}</p>
        )}
      </div>
      {src?.shape === "pdf" && page && (
        <>
          <Button type="button" size="sm" variant="ghost" className="-ml-2 self-start text-muted-foreground" onClick={() => setWhole(true)}>
            See the whole page
          </Button>
          <Sheet open={whole} onOpenChange={setWhole}>
            <SheetContent side="right" className="w-full max-w-[720px] gap-0 p-0">
              <WholePage rfpId={rfpId} file={file} src={src} overlays={overlays} lit={lit} start={page} />
            </SheetContent>
          </Sheet>
        </>
      )}
    </div>
  );
}

function WholePage({ rfpId, file, src, overlays, lit, start }: { rfpId: string; file: FileReadView; src: SourcePages; overlays: Overlay[]; lit: ReadonlySet<string>; start: number }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const [page, setPage] = useState(start);
  const pdf = usePdf(fileUrl(rfpId, file.package_item_id));
  return (
    <>
      <SheetHeader className="flex-row items-center gap-2 border-b border-border py-2 pr-12">
        <SheetTitle className="min-w-0 truncate">{file.name}</SheetTitle>
        <span className="ml-auto" />
        <PageTurn page={page} pages={src.pages} onPage={setPage} />
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3">
        <div ref={frame} className="w-full">
          {pdf.doc && width > 0 ? <PdfPage doc={pdf.doc} page={page} width={width} overlays={overlays} active={lit} label={`${file.name}, page ${page}`} /> : <p className="text-meta text-muted-foreground">{pdf.error ?? `Opening ${file.name}…`}</p>}
        </div>
      </div>
    </>
  );
}
