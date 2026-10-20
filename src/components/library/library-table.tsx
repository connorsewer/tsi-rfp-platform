"use client";

import { columnVisibilityFeature, createColumnHelper, tableFeatures, useTable, type ColumnVisibilityState, type Updater } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import Link from "next/link";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TrustChip } from "./trust-chip";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { encode } from "@/components/tsi/governance-map";
import type { LibraryRow } from "@/lib/library/facets";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { LobTag } from "@/components/tsi/lob-tag";
import { fmt, lobText, originLabel, shortDate, topicLabel, typeLabel } from "./labels";
import { Tip } from "@/components/tsi/tip";

/** Past this many rows the body renders only what's on screen (components.md: virtualize past about 200). */
const VIRTUALIZE_AFTER = 200;

export const OPTIONAL_COLUMNS = ["lob", "owner", "lastUsed", "lastReviewed", "origin", "type", "length"] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const OPTIONAL_LABELS: Record<OptionalColumn, string> = {
  lob: "Line of business",
  owner: "Owner",
  lastUsed: "Last used",
  lastReviewed: "Last reviewed",
  origin: "Origin",
  type: "Type",
  length: "Length",
};

export interface LibraryTableRow extends LibraryRow {
  snippet?: string;
  /** Holds some of the search words, not all. */
  near?: boolean;
}

const features = tableFeatures({ columnVisibilityFeature });
const helper = createColumnHelper<typeof features, LibraryTableRow>();

/**
 * Width, drop point and alignment per column. Table layout is fixed, so the header row sets the
 * widths. Below `xl` (36rem: a phone, or the evidence panel open) the row stacks: the title wraps
 * to two lines and the trust, topic and match text move under it (StackedFacts), so they aren't
 * columns. A narrower table (the preview open) drops LOB, then topic, so the fixed-width columns
 * never squeeze the title to nothing. The optional columns have no room on a stacked row.
 */
const COL: Record<string, { w: string; hide?: TableHide; numeric?: boolean; td?: string }> = {
  title: { w: "w-auto", td: "@max-xl:h-auto @max-xl:py-2 @max-xl:whitespace-normal" },
  match: { w: "w-[30%]", hide: "xl", td: "text-muted-foreground" },
  summary: { w: "w-[36%]", hide: "2xl", td: "text-muted-foreground" },
  trust: { w: "w-[128px]", hide: "xl" },
  topic: { w: "w-[160px] @7xl:w-[180px]", hide: "3xl" },
  lob: { w: "w-[128px]", hide: "4xl" },
  used: { w: "w-[72px] pr-4", numeric: true, td: "pr-4" },
  // Chosen columns drop one by one as the frame narrows, so the title always keeps ~200 px or more.
  owner: { w: "w-[120px]", hide: "xl" },
  lastUsed: { w: "w-[92px]", hide: "4xl", td: "tabular-nums" },
  lastReviewed: { w: "w-[108px]", hide: "5xl", td: "tabular-nums" },
  origin: { w: "w-[132px]", hide: "7xl" },
  type: { w: "w-[112px]", hide: "7xl" },
  length: { w: "w-[76px]", hide: "6xl", numeric: true },
};

/**
 * The snippet's matched words. FTS marks them (\u0002…\u0003), stemmed forms and a
 * half-typed last word included; typed words are the fallback for an unmarked snippet.
 */
function Highlight({ text, words }: { text: string; words: string[] }) {
  const marked = text.includes("\u0002");
  if (!marked && !words.length) return <>{text}</>;
  const parts = marked ? text.split(/\u0002|\u0003/) : text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <span key={i} className="font-semibold text-foreground">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

const plainSnippet = (s: string) => s.replace(/[\u0002\u0003]/g, "");

/**
 * The second line of a stacked row on a narrow table: the match text while searching,
 * otherwise the trust state, then the topic.
 */
function StackedFacts({ row, words, stacked }: { row: LibraryTableRow; words: string[]; stacked?: boolean }) {
  if (row.snippet) {
    return (
      <span className={cn("mt-0.5 text-meta text-muted-foreground", stacked ? "line-clamp-2" : "hidden @max-xl:line-clamp-2")}>
        {row.near && <span className="text-tertiary">Some of the words · </span>}
        <Highlight text={row.snippet} words={words} />
      </span>
    );
  }
  const e = encode("trust", row.trust);
  // The narrow row names the trust state too, unreviewed included, as the column does.
  const facts = [e.label, row.topic.length ? row.topic.map(topicLabel).join(", ") : null].filter(Boolean);
  if (!facts.length) return null;
  return <span className="mt-0.5 hidden truncate text-meta text-muted-foreground @max-xl:block">{facts.join(" · ")}</span>;
}

/**
 * The whole text of a cell the fixed layout may cut short, as the cell's own tooltip (no truncated cell without one). The cell is what truncates, so the title sits on it.
 */
function cellTip(id: string, r: LibraryTableRow, names: Map<string, string>): string | undefined {
  switch (id) {
    case "summary":
      return r.summary ?? undefined;
    case "match":
      return r.snippet ? plainSnippet(r.snippet) : undefined;
    case "topic":
      return r.topic.length ? r.topic.map(topicLabel).join(", ") : undefined;
    case "lob":
      return lobText(r.lob);
    case "owner":
      return r.owner ? actorName(r.owner, names) : undefined;
    case "origin":
      return originLabel(r.origin);
    case "type":
      return typeLabel(r.type);
    default:
      return undefined;
  }
}

function useColumns(roster: Record<string, string>, words: string[]) {
  return useMemo(() => {
    const names = new Map(Object.entries(roster));
    return helper.columns([
        helper.accessor("title", {
          header: "Title",
          cell: (c) => c.getValue(),
        }),
        helper.accessor((r) => r.summary ?? "", {
          id: "summary",
          header: "Summary",
          cell: (c) => c.getValue(),
        }),
        helper.accessor((r) => r.snippet ?? "", {
          id: "match",
          header: "Why it matched",
          cell: (c) => (
            <span>
              {c.row.original.near && <span className="text-tertiary">Some of the words · </span>}
              <Highlight text={c.getValue()} words={words} />
            </span>
          ),
        }),
        helper.accessor("trust", {
          header: "Trust",
          cell: (c) => <TrustChip status={c.getValue()} />,
        }),
        helper.accessor("topic", {
          header: "Topic",
          cell: (c) => {
            const t = c.getValue();
            if (!t.length) return <span className="text-tertiary">None</span>;
            return <span>{topicLabel(t[0])}{t.length > 1 && <span className="text-muted-foreground"> +{t.length - 1}</span>}</span>;
          },
        }),
        helper.accessor("lob", {
          header: "LOB",
          // D-206, X-15: every line of business draws as a tag; Company-wide and several take the neutral one.
          cell: (c) => {
            const l = c.getValue();
            if (l.length === 0) return <span className="text-muted-foreground">{lobText(l)}</span>;
            return <LobTag values={l} text={lobText(l)} />;
          },
        }),
        helper.accessor("used", {
          // D-256: what the number adds up.
          header: () => (
            <Tip text="Uses in Responsive, plus each bid sent since July" plain describes>
              <span>Used</span>
            </Tip>
          ),
          cell: (c) => (c.getValue() === null ? <span className="text-tertiary">0</span> : fmt(c.getValue()!)),
        }),
        helper.accessor("owner", {
          header: "Owner",
          cell: (c) => (c.getValue() ? actorName(c.getValue(), names) : <span className="text-tertiary">No owner</span>),
        }),
        helper.accessor("lastUsed", {
          header: "Last used",
          cell: (c) => shortDate(c.getValue()) ?? <span className="text-tertiary">Never</span>,
        }),
        helper.accessor("lastReviewed", {
          header: "Last reviewed",
          cell: (c) => shortDate(c.getValue()) ?? <span className="text-tertiary">Never</span>,
        }),
        helper.accessor("origin", { header: "Origin", cell: (c) => originLabel(c.getValue()) }),
        helper.accessor("type", { header: "Type", cell: (c) => typeLabel(c.getValue()) }),
        helper.accessor("length", { header: "Length", cell: (c) => fmt(c.getValue()) }),
    ]);
  }, [roster, words]);
}

export interface LibraryTableHandle {
  /** Scroll the row at this index into view below the sticky header. */
  reveal: (index: number) => void;
}

export interface LibraryTableProps {
  rows: LibraryTableRow[];
  selectedId: string | null;
  visible: ColumnVisibilityState;
  onVisibleChange: (next: ColumnVisibilityState) => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  roster: Record<string, string>;
  words: string[];
  /**
   * Search results as stacked rows, title over the matching words, so the title isn't
   * squeezed between a match column and the fixed ones. The page hides those columns.
   */
  stacked?: boolean;
  /** Line of business drops on a narrow pane; ticked in Columns it stays down to the stacked layout. */
  pinLob?: boolean;
  /** The page's scroll container: `<main>` in the shell. */
  scrollerId?: string;
  /** D-048: entries picked for a bulk change. The checkbox column shows when this is passed. */
  picked?: ReadonlySet<string>;
  /** `range` is a shift-click: pick everything from the last one picked to this one. */
  onPick?: (id: string, index: number, range: boolean) => void;
  onPickAll?: () => void;
  /** The rows on screen changed (first and last index), so the page can fetch their snippets. */
  onRangeChange?: (start: number, end: number) => void;
}

const HEADER_H = 30;

/**
 * content-home.md DataTable. TanStack Table (v9) for columns and visibility, TanStack
 * Virtual for the body past 200 rows. The page's `<main>` is the scroller, so the header
 * is sticky to it and the whole page scrolls like the prototype.
 */
export const LibraryTable = forwardRef<LibraryTableHandle, LibraryTableProps>(function LibraryTable(
  { rows, selectedId, visible, onVisibleChange, onSelect, onOpen, roster, words, stacked, pinLob, scrollerId = "main", picked, onPick, onPickAll, onRangeChange },
  ref,
) {
  const columns = useColumns(roster, words);
  const names = useMemo(() => new Map(Object.entries(roster)), [roster]);
  const onColumnVisibilityChange = useCallback(
    (u: Updater<ColumnVisibilityState>) => onVisibleChange(typeof u === "function" ? u(visible) : u),
    [onVisibleChange, visible],
  );
  const table = useTable({ features, columns, data: rows, getRowId: (r) => r.id, state: { columnVisibility: visible }, onColumnVisibilityChange });

  const virtual = rows.length > VIRTUALIZE_AFTER;
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [margin, setMargin] = useState(0);
  useEffect(() => setScroller(document.getElementById(scrollerId)), [scrollerId]);

  // Distance from the top of the scroller's content to the first body row.
  useLayoutEffect(() => {
    if (!scroller || !bodyRef.current) return;
    const measure = () => {
      const m = bodyRef.current!.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setMargin((prev) => (Math.abs(prev - m) > 1 ? m : prev));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    return () => ro.disconnect();
  }, [scroller]);

  const rowModel = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: rowModel.length,
    getScrollElement: () => scroller,
    estimateSize: () => 36,
    getItemKey: (i) => rowModel[i]?.id ?? i,
    overscan: 12,
    scrollMargin: margin,
    scrollPaddingStart: HEADER_H,
    enabled: virtual && !!scroller,
  });

  useImperativeHandle(
    ref,
    () => ({
      reveal(index) {
        if (virtual) virtualizer.scrollToIndex(index, { align: "auto" });
        else bodyRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
      },
    }),
    [virtual, virtualizer],
  );

  const items = virtual ? virtualizer.getVirtualItems() : null;
  const indexes = items ? items.map((i) => i.index) : rowModel.map((_, i) => i);
  const first = indexes[0] ?? 0;
  const last = indexes[indexes.length - 1] ?? 0;
  useEffect(() => onRangeChange?.(first, last), [first, last, onRangeChange]);
  const padTop = items?.length ? items[0].start - margin : 0;
  const padBottom = items?.length ? virtualizer.getTotalSize() - (items[items.length - 1].end - margin) : 0;
  const pickable = !!picked && !!onPick;
  const pickedHere = pickable ? rowModel.reduce((n, r) => n + (picked!.has(r.id) ? 1 : 0), 0) : 0;
  // Checkboxes stay out of the way until a row is hovered or something is picked.
  const quiet = pickable && picked!.size === 0;
  const BOX = "size-3.5 cursor-pointer after:hidden focus-visible:opacity-100 [&_svg]:size-3";

  return (
    <Table scroll="page" fixed aria-label="Library entries" aria-rowcount={rowModel.length + 1}>
      <TableHeader sticky>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id} className="group/head">
            {pickable && (
              <TableHead className="w-8 cursor-pointer pl-3" hide="xl" onClick={(e) => e.target === e.currentTarget && onPickAll?.()}>
                <Tip text={pickedHere === rowModel.length ? "Unpick all" : `Pick all ${fmt(rowModel.length)} shown (Shift X)`}><Checkbox
                  aria-label={pickedHere === rowModel.length ? "Unpick every entry shown" : `Pick all ${fmt(rowModel.length)} entries shown`}
                  checked={rowModel.length > 0 && pickedHere === rowModel.length}
                  indeterminate={pickedHere > 0 && pickedHere < rowModel.length}
                  onCheckedChange={() => onPickAll?.()}
                  className={cn(BOX, quiet && "opacity-0 group-hover/head:opacity-100")}
                /></Tip>
              </TableHead>
            )}
            {group.headers.map((header) => {
              const c = COL[header.column.id];
              return (
                <TableHead key={header.id} hide={header.column.id === "lob" && pinLob ? "xl" : c?.hide} numeric={c?.numeric} className={c?.w}>
                  <table.FlexRender header={header} />
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <tbody ref={bodyRef}>
        {/* One bare cell: a colSpan counting columns a narrow frame hides adds grid columns, and a
            fixed-layout table then shares its width with them (the phone table squeezed to a third). */}
        {padTop > 0 && (
          <tr aria-hidden>
            <td style={{ height: padTop }} className="p-0" />
          </tr>
        )}
        {indexes.map((index) => {
          const row = rowModel[index];
          if (!row) return null;
          const selected = row.id === selectedId;
          const isPicked = pickable && picked!.has(row.id);
          return (
            <TableRow
              key={row.id}
              data-row={row.id}
              data-index={index}
              ref={virtual ? virtualizer.measureElement : undefined}
              selected={selected}
              aria-current={selected || undefined}
              aria-rowindex={index + 2}
              onClick={() => onSelect(row.id)}
              onDoubleClick={() => onOpen(row.id)}
              aria-selected={pickable ? isPicked : selected}
              className={cn(
                "group scroll-mt-row-head has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-focus",
                !selected && isPicked && "bg-selection hover:bg-selection",
              )}
            >
              {pickable && (
                <TableCell
                  hide="xl"
                  className="w-8 cursor-pointer py-0 pl-3"
                  // The whole cell picks, not just the 14 px box. The box keeps its own handler.
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.target === e.currentTarget) onPick!(row.id, index, e.shiftKey);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    aria-label={`Pick ${row.original.title}`}
                    checked={isPicked}
                    onClick={(e) => onPick!(row.id, index, e.shiftKey)}
                    className={cn(BOX, quiet && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  />
                </TableCell>
              )}
              {row.getVisibleCells().map((cell) => {
                const c = COL[cell.column.id];
                return (
                  <TableCell
                    key={cell.id}
                    hide={cell.column.id === "lob" && pinLob ? "xl" : c?.hide}
                    numeric={c?.numeric}
                    title={cellTip(cell.column.id, row.original, names)}
                    className={cn("max-w-0 truncate py-0 whitespace-nowrap", c?.td, stacked && cell.column.id === "title" && "h-auto py-2 whitespace-normal")}
                  >
                    {cell.column.id === "title" ? (
                      <Link
                        href={`/content/${row.id}`}
                        title={row.original.title}
                        className={cn("block w-fit max-w-full truncate text-foreground outline-none hover:underline @max-xl:line-clamp-2 @max-xl:whitespace-normal", stacked && "line-clamp-2 whitespace-normal")}
                        // Tab reaches each row through its title, and focus selects it like a click does.
                        onFocus={() => {
                          if (!selected) onSelect(row.id);
                        }}
                        // A click on the title opens the entry, like any link. A click elsewhere on the row selects it and previews.
                        onClick={(e) => e.stopPropagation()}
                      >
                        {row.original.title}
                      </Link>
                    ) : null}
                    {cell.column.id === "title" ? <StackedFacts row={row.original} words={words} stacked={stacked} /> : <table.FlexRender cell={cell} />}
                  </TableCell>
                );
              })}
            </TableRow>
          );
        })}
        {padBottom > 0 && (
          <tr aria-hidden>
            <td style={{ height: padBottom }} className="p-0" />
          </tr>
        )}
      </tbody>
    </Table>
  );
});
