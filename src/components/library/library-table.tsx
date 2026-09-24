"use client";

import { columnVisibilityFeature, createColumnHelper, tableFeatures, useTable, type ColumnVisibilityState, type Updater } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import Link from "next/link";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Checkbox } from "@/components/ui/checkbox";
import { encode } from "@/components/tsi/governance-map";
import type { LibraryRow } from "@/lib/library/facets";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { fmt, lobText, originLabel, shortDate, topicLabel, typeLabel } from "./labels";

/** Past this many rows the body renders only what's on screen (components.md: virtualize past about 200). */
export const VIRTUALIZE_AFTER = 200;

export const OPTIONAL_COLUMNS = ["owner", "lastUsed", "lastReviewed", "origin", "type", "length"] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const OPTIONAL_LABELS: Record<OptionalColumn, string> = {
  owner: "Owner",
  lastUsed: "Last used",
  lastReviewed: "Last reviewed",
  origin: "Origin",
  type: "Type",
  length: "Length",
};

export interface LibraryTableRow extends LibraryRow {
  snippet?: string;
}

const features = tableFeatures({ columnVisibilityFeature });
const helper = createColumnHelper<typeof features, LibraryTableRow>();

/** Width and alignment per column. Table layout is fixed, so the header row sets the widths. */
const COL: Record<string, { th: string; td?: string }> = {
  title: { th: "w-auto" },
  match: { th: "w-[36%]", td: "text-muted-foreground" },
  summary: { th: "w-[36%] @max-[40rem]:hidden", td: "text-muted-foreground @max-[40rem]:hidden" },
  trust: { th: "w-[128px] @max-[28rem]:hidden", td: "@max-[28rem]:hidden" },
  // Container queries: a narrow table (evidence panel open) drops the low-priority columns first.
  topic: { th: "w-[118px] @max-[30rem]:hidden", td: "@max-[30rem]:hidden" },
  lob: { th: "w-[84px] @max-[36rem]:hidden", td: "@max-[36rem]:hidden" },
  used: { th: "w-[56px] text-right", td: "text-right tabular-nums" },
  owner: { th: "w-[120px]" },
  lastUsed: { th: "w-[92px]", td: "tabular-nums" },
  lastReviewed: { th: "w-[108px]", td: "tabular-nums" },
  origin: { th: "w-[132px]" },
  type: { th: "w-[112px]" },
  length: { th: "w-[76px] text-right", td: "text-right tabular-nums" },
};

function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((part, i) =>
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
          cell: (c) => <span title={c.getValue()}>{c.getValue()}</span>,
        }),
        helper.accessor((r) => r.snippet ?? "", {
          id: "match",
          header: "Why it matched",
          cell: (c) => (
            <span title={c.getValue()}>
              <Highlight text={c.getValue()} words={words} />
            </span>
          ),
        }),
        helper.accessor("trust", {
          header: "Trust",
          cell: (c) => {
            // Exceptions only: nearly every imported entry is unreviewed, so that state reads as quiet
            // text and the chip is kept for the entries that differ.
            const e = encode("trust", c.getValue());
            if (c.getValue() === "imported_unreviewed") return <span className="text-tertiary">{e.label}</span>;
            return <GovernanceChip family={e.family} label={e.label} icon={e.icon} title={e.label} />;
          },
        }),
        helper.accessor("topic", {
          header: "Topic",
          cell: (c) => {
            const t = c.getValue();
            if (!t.length) return <span className="text-tertiary">None</span>;
            return <span title={t.map(topicLabel).join(", ")}>{topicLabel(t[0])}{t.length > 1 && <span className="text-muted-foreground"> +{t.length - 1}</span>}</span>;
          },
        }),
        helper.accessor("lob", {
          header: "LOB",
          cell: (c) => <span title={lobText(c.getValue())}>{lobText(c.getValue())}</span>,
        }),
        helper.accessor("used", {
          header: "Used",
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
  /** Query words to mark in the snippet column. */
  words: string[];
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
  { rows, selectedId, visible, onVisibleChange, onSelect, onOpen, roster, words, scrollerId = "main", picked, onPick, onPickAll, onRangeChange },
  ref,
) {
  const columns = useColumns(roster, words);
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
  const colSpan = table.getVisibleLeafColumns().length + (pickable ? 1 : 0);
  const pickedHere = pickable ? rowModel.reduce((n, r) => n + (picked!.has(r.id) ? 1 : 0), 0) : 0;
  // Checkboxes stay out of the way until a row is hovered or something is picked.
  const quiet = pickable && picked!.size === 0;
  const BOX = "size-3.5 cursor-pointer after:hidden focus-visible:opacity-100 [&_svg]:size-3";

  return (
    <table className="w-full table-fixed border-separate border-spacing-0 text-table" aria-label="Library entries" aria-rowcount={rowModel.length + 1}>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id} className="group/head">
            {pickable && (
              <th scope="col" className="sticky top-0 z-10 h-row-head w-8 border-b border-border bg-surface-subtle pl-3 text-left">
                <Checkbox
                  aria-label={pickedHere === rowModel.length ? "Unpick every entry shown" : `Pick all ${fmt(rowModel.length)} entries shown`}
                  title={pickedHere === rowModel.length ? "Unpick all" : `Pick all ${fmt(rowModel.length)} shown (Shift X)`}
                  checked={rowModel.length > 0 && pickedHere === rowModel.length}
                  indeterminate={pickedHere > 0 && pickedHere < rowModel.length}
                  onCheckedChange={() => onPickAll?.()}
                  className={cn(BOX, quiet && "opacity-0 group-hover/head:opacity-100")}
                />
              </th>
            )}
            {group.headers.map((header) => (
              <th
                key={header.id}
                scope="col"
                className={cn(
                  "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-medium whitespace-nowrap text-muted-foreground",
                  COL[header.column.id]?.th,
                )}
              >
                <table.FlexRender header={header} />
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody ref={bodyRef}>
        {padTop > 0 && (
          <tr aria-hidden>
            <td colSpan={colSpan} style={{ height: padTop }} className="p-0" />
          </tr>
        )}
        {indexes.map((index) => {
          const row = rowModel[index];
          if (!row) return null;
          const selected = row.id === selectedId;
          const isPicked = pickable && picked!.has(row.id);
          return (
            <tr
              key={row.id}
              data-index={index}
              ref={virtual ? virtualizer.measureElement : undefined}
              aria-current={selected || undefined}
              aria-rowindex={index + 2}
              onClick={() => onSelect(row.id)}
              onDoubleClick={() => onOpen(row.id)}
              aria-selected={pickable ? isPicked : selected}
              className={cn(
                "group cursor-default scroll-mt-row-head has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-focus",
                selected ? "row-selected" : isPicked ? "bg-selection" : "hover:bg-surface-hover",
              )}
            >
              {pickable && (
                <td className="h-row w-8 border-b border-border pl-3" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    aria-label={`Pick ${row.original.title}`}
                    checked={isPicked}
                    onClick={(e) => onPick!(row.id, index, e.shiftKey)}
                    className={cn(BOX, quiet && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  />
                </td>
              )}
              {row.getVisibleCells().map((cell) => (
                <td
                  key={cell.id}
                  className={cn(
                    "h-row max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap",
                    COL[cell.column.id]?.td,
                  )}
                >
                  {cell.column.id === "title" ? (
                    <Link
                      href={`/content/${row.id}`}
                      title={row.original.title}
                      className="block truncate text-foreground outline-none"
                      // L-21: Tab reaches each row through its title, and focus selects it like a click does.
                      onFocus={() => {
                        if (!selected) onSelect(row.id);
                      }}
                      onClick={(e) => {
                        // A mouse click selects (the preview follows); a keyboard Enter or a modified click opens the item.
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.detail === 0) return;
                        e.preventDefault();
                      }}
                    >
                      {row.original.title}
                    </Link>
                  ) : (
                    <table.FlexRender cell={cell} />
                  )}
                </td>
              ))}
            </tr>
          );
        })}
        {padBottom > 0 && (
          <tr aria-hidden>
            <td colSpan={colSpan} style={{ height: padBottom }} className="p-0" />
          </tr>
        )}
      </tbody>
    </table>
  );
});
