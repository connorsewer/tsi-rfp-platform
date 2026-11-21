"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { Circle } from "lucide-react";
import Link from "@/components/ui/link";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { LobTag } from "@/components/tsi/lob-tag";
import { Tip } from "@/components/tsi/tip";
import { CLEANUP_LABELS, type CleanupFlag } from "@/lib/library/cleanup";
import { listFlag } from "@/lib/library/cleanup-reason";
import { TRUST_GROUP_LABELS, entryHref, groupByTrust, titleParts, trustGroup, type ListContext } from "@/lib/library/reading";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { Highlight } from "./highlight";
import type { LibraryTableHandle, LibraryTableRow } from "./library-table";
import { fmt, lobText, shortDate, topicLabel } from "./labels";
import { TrustChip } from "./trust-chip";

/** Past this many rows the list renders only what's on screen, as the table does. */
const VIRTUALIZE_AFTER = 200;
/** A comfortable row with a two-line question and opening (measured 123 to 143 px). */
const ROW_ESTIMATE = 136;
const GROUP_H = 33;
/** The page's sticky toolbar above the list (library-view.tsx, h-11). */
const TOOLBAR_H = 44;

const USED_TIP = "Uses in Responsive, plus each bid sent since July";

/** Flags a row names in its meta line. Never used and Not in the last export are on no one's list (Nikki, 19 Oct). */
const QUIET_FLAGS = new Set<string>(["never_used", "not_in_export"]);

type Heading = { kind: "group"; label: string; count: number; key: string };
type Item = Heading | { kind: "row"; row: LibraryTableRow; index: number };

export interface ReadingListProps {
  /** In the order they read: grouped by trust when `grouped` (the page sorts them so). */
  rows: LibraryTableRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  roster: Record<string, string>;
  words: string[];
  /** The cleanup list showing, so a row's link lets the entry page step through it (list-place.ts). */
  from?: ListContext | null;

  /** Group under trust headings (Approved, In review, Unreviewed…); the page says when (reading.ts groupsUnder). */
  grouped: boolean;
  /** The preview is open beside the list, so each opening shortens to one line. */
  previewing?: boolean;
  /** A cleanup list is showing: each row says why it is on it (LibraryRow.reason). */
  reasons?: boolean;
  scrollerId?: string;
  picked?: ReadonlySet<string>;
  onPick?: (id: string, index: number, range: boolean) => void;
  onRangeChange?: (start: number, end: number) => void;
}

/**
 * D-258. Entries as a reading list (DESIGN.md Workbench, Reading lists): the question in full, the
 * answer's first words in the reading face, one meta line, and Used at the end. A click previews,
 * the question is the link that opens the entry, the box picks. The table is one click away.
 */
export const ReadingList = forwardRef<LibraryTableHandle, ReadingListProps>(function ReadingList(
  { rows, selectedId, onSelect, onOpen, roster, words, from, grouped, previewing, reasons, scrollerId = "main", picked, onPick, onRangeChange },
  ref,
) {
  const names = useMemo(() => new Map(Object.entries(roster)), [roster]);
  // Headings and rows in one flat run, so one virtualizer measures both. Row indexes stay the page's.
  // Ungrouped (search, the usage sorts) there are no headings: the rows follow the sort.
  const { items, rowAt } = useMemo(() => {
    const out: Item[] = [];
    const at: number[] = [];
    let index = 0;
    const groups = grouped
      ? groupByTrust(rows).map((g) => ({ key: g.group, label: TRUST_GROUP_LABELS[g.group], rows: g.rows }))
      : [{ key: "", label: "", rows }];
    for (const g of groups) {
      if (g.key) out.push({ kind: "group", key: g.key, label: g.label, count: g.rows.length });
      for (const row of g.rows) {
        at.push(out.length);
        out.push({ kind: "row", row, index: index++ });
      }
    }
    return { items: out, rowAt: at };
  }, [grouped, rows]);

  const virtual = rows.length > VIRTUALIZE_AFTER;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [margin, setMargin] = useState(0);
  useEffect(() => setScroller(document.getElementById(scrollerId)), [scrollerId]);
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

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller,
    estimateSize: (i) => (items[i]?.kind === "group" ? GROUP_H : ROW_ESTIMATE),
    getItemKey: (i) => {
      const it = items[i];
      return !it ? i : it.kind === "group" ? `g:${it.key}` : it.row.id;
    },
    overscan: 8,
    // data-index is the row's place in the page's list (reveal, picking); the virtualizer counts headings too.
    indexAttribute: "data-index-item",
    scrollMargin: margin,
    // The toolbar and the pinned heading cover the top of the list, so a revealed row lands under them.
    scrollPaddingStart: (grouped ? GROUP_H : 0) + TOOLBAR_H,
    enabled: virtual && !!scroller,
  });

  useImperativeHandle(
    ref,
    () => ({
      reveal(index) {
        const at = rowAt[index];
        if (at === undefined) return;
        if (virtual) virtualizer.scrollToIndex(at, { align: "auto" });
        else bodyRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
      },
    }),
    [virtual, virtualizer, rowAt],
  );

  const vItems = virtual ? virtualizer.getVirtualItems() : null;
  const shown = vItems ? vItems.map((v) => v.index) : items.map((_, i) => i);
  const rowIndexes = shown.map((i) => items[i]).filter((it): it is Extract<Item, { kind: "row" }> => it?.kind === "row").map((it) => it.index);
  const first = rowIndexes[0] ?? 0;
  const last = rowIndexes[rowIndexes.length - 1] ?? 0;
  useEffect(() => onRangeChange?.(first, last), [first, last, onRangeChange]);
  const padTop = vItems?.length ? vItems[0].start - margin : 0;
  const padBottom = vItems?.length ? virtualizer.getTotalSize() - (vItems[vItems.length - 1].end - margin) : 0;

  // A heading that scrolled away is gone from a virtual list, so there one pinned heading names the
  // group under the top edge and stands in for the first. A whole list keeps its own sticky headings.
  const pinned = useMemo((): Heading | null => {
    if (!vItems?.length) return null;
    const top = (virtualizer.scrollOffset ?? 0) - margin + TOOLBAR_H + GROUP_H;
    let current: Heading | null = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind !== "group") continue;
      const start = virtualizer.measurementsCache[i]?.start;
      if (current && (start === undefined || start - margin > top)) break;
      current = it;
    }
    return current;
  }, [items, vItems, virtualizer.scrollOffset, virtualizer.measurementsCache, margin]);

  const pickable = !!picked && !!onPick;
  const quiet = pickable && picked!.size === 0;

  // Rows are a list with their place in it, so a screen reader hears "3 of 1,204". Headings are drawn
  // for the eye; each row says its own trust group instead (headings can't sit inside a list).
  return (
    <div role="region" aria-label="Library entries" className="relative">
      {pinned && <GroupHeading label={pinned.label} count={pinned.count} pickable={pickable} />}
      <div ref={bodyRef} role="list" aria-label="Entries">
        {padTop > 0 && <div aria-hidden style={{ height: padTop }} />}
        {shown.map((i) => {
          const it = items[i];
          if (!it) return null;
          if (it.kind === "group") {
            // In a virtual list the pinned heading stands in for the first.
            if (virtual && i === 0) return <div key={`g:${it.key}`} data-index-item={i} ref={virtualizer.measureElement} aria-hidden className="h-0" />;
            return (
              <div key={`g:${it.key}`} aria-hidden data-index-item={i} ref={virtual ? virtualizer.measureElement : undefined} className={cn(!virtual && "sticky top-0 z-[2] @xl:top-11")}>
                <GroupHeading label={it.label} count={it.count} pickable={pickable} />
              </div>
            );
          }
          return (
            <ReadingRow
              key={it.row.id}
              itemIndex={i}
              measure={virtual ? virtualizer.measureElement : undefined}
              row={it.row}
              index={it.index}
              total={rows.length}
              names={names}
              words={words}
              from={from}
              nextId={rows[it.index + 1]?.id}
              grouped={grouped}
              previewing={!!previewing}
              reason={reasons ? it.row.reason : null}
              selected={it.row.id === selectedId}
              picked={pickable ? picked!.has(it.row.id) : undefined}
              quiet={quiet}
              onSelect={onSelect}
              onOpen={onOpen}
              onPick={onPick}
            />
          );
        })}
        {padBottom > 0 && <div aria-hidden style={{ height: padBottom }} />}
      </div>
    </div>
  );
});

const BOX = "size-3.5 cursor-pointer after:hidden focus-visible:opacity-100 [&_svg]:size-3";

/** `pickable` keeps the box strip's width, so the heading lines up with the questions under it. */
function GroupHeading({ label, count, pickable }: { label: string; count: number; pickable: boolean }) {
  return (
    <div className="group/heading sticky top-0 z-[2] flex h-[33px] @xl:top-11 items-center gap-2 border-y border-border bg-surface-subtle px-(--gutter) text-table font-semibold text-muted-foreground">
      {pickable && <span aria-hidden className="-ml-3 w-5 shrink-0 @max-xl:hidden" />}
      <span>{label}</span>
      <span className="font-normal text-tertiary tabular-nums">{fmt(count)}</span>
    </div>
  );
}

interface ReadingRowProps {
  row: LibraryTableRow;
  index: number;
  /** Rows in the list, for the row's place in it. */
  total: number;
  itemIndex: number;
  measure?: (el: Element | null) => void;
  names: Map<string, string>;
  words: string[];
  from?: ListContext | null;
  /** The row after it in the list, for the entry page's Next once this one is settled. */
  nextId?: string;
  grouped: boolean;
  previewing: boolean;
  /** Why the row is on the cleanup list showing; null outside one. */
  reason?: string | null;
  selected: boolean;
  /** Undefined for a viewer: no box. */
  picked?: boolean;
  quiet: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onPick?: (id: string, index: number, range: boolean) => void;
}

function ReadingRow({ row, index, total, itemIndex, measure, names, words, from, nextId, grouped, previewing, reason, selected, picked, quiet, onSelect, onOpen, onPick }: ReadingRowProps) {
  const { prefix, question } = titleParts(row.title);
  const flags = row.cleanup.filter((f) => !QUIET_FLAGS.has(f));
  // On a cleanup list the flag that put the row there gets its own line with what the pass found.
  const reasonFlag = reason ? listFlag(row.list, flags) : null;
  const metaFlags = reasonFlag ? flags.filter((f) => f !== reasonFlag) : flags;
  const topics = row.topic.map(topicLabel);
  const lastUsed = shortDate(row.lastUsed);
  // Under a trust heading the verdict is said already; ungrouped, the row marks only the exceptions to Unreviewed (rule 7).
  const showTrust = !grouped && (row.trust !== "imported_unreviewed" || !!row.sent);
  const link = (
    <Link
      href={entryHref(row.id, words, from ? { ...from, at: index, next: nextId } : null)}
      className="line-clamp-2 text-body font-medium text-pretty text-foreground outline-none hover:underline focus-visible:outline-none"
      // The row draws the focus ring (has-[a:focus-visible]); focus selects it like a click does.
      onFocus={() => {
        if (!selected) onSelect(row.id);
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {grouped && <span className="sr-only">{TRUST_GROUP_LABELS[trustGroup(row.trust)]}: </span>}
      {prefix && <span className="font-normal text-tertiary">{prefix} · </span>}
      <Highlight text={question} words={words} />
    </Link>
  );
  return (
    <div
      role="listitem"
      aria-posinset={index + 1}
      aria-setsize={total}
      data-row={row.id}
      data-index={index}
      data-index-item={itemIndex}
      ref={measure}
      data-selected={selected || undefined}
      aria-current={selected || undefined}
      onClick={() => onSelect(row.id)}
      onDoubleClick={() => onOpen(row.id)}
      className={cn(
        "group relative flex cursor-default gap-3 border-b border-border px-(--gutter) py-3.5 hover:bg-surface-hover [[data-density=compact]_&]:py-2.5",
        "has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-focus",
        selected && "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)] hover:bg-surface-selected",
        !selected && picked && "bg-selection hover:bg-selection",
      )}
    >
      {picked !== undefined && onPick && (
        <span
          className="-ml-3 flex w-5 shrink-0 cursor-pointer justify-center pt-[3px] @max-xl:hidden"
          // The strip picks, not just the 14 px box.
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) onPick(row.id, index, e.shiftKey);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Checkbox
            aria-label={`Pick ${row.title}`}
            checked={picked}
            onClick={(e) => {
              e.stopPropagation();
              onPick(row.id, index, e.shiftKey);
            }}
            className={cn(BOX, quiet && "opacity-0 group-hover:opacity-100")}
          />
        </span>
      )}
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-6 @max-xl:grid-cols-1">
        <div className="min-w-0">
          {/* A question cut at two lines shows whole in a tooltip (the preview and the page show it too). */}
          {row.title.length > 140 ? <Tip text={row.title}>{link}</Tip> : link}
          {/* C7 (PR 6): the preview sits a step under the question, Literata at 14 (14 on a phone too, where the question is 15). */}
          {(row.snippet || row.opening) && (
            <p className={cn("mt-1 line-clamp-2 max-w-[96ch] font-reading text-table leading-5.5 text-muted-foreground max-sm:text-meta max-sm:leading-5.5 [[data-density=compact]_&]:line-clamp-1", previewing && "line-clamp-1")}>
              {row.snippet ? (
                <>
                  {row.near && <span className="font-sans text-meta text-tertiary">Some of the words · </span>}
                  <Highlight text={row.snippet} words={words} />
                </>
              ) : (
                row.opening
              )}
            </p>
          )}
          {reasonFlag && (
            <p className="mt-1.5 flex max-w-[96ch] items-start gap-1.5 text-meta text-muted-foreground">
              <Circle aria-hidden className="mt-[3px] size-3 shrink-0" />
              <span className="line-clamp-2 min-w-0 text-pretty [[data-density=compact]_&]:line-clamp-1">
                <span className="font-medium text-foreground">{CLEANUP_LABELS[reasonFlag]}</span> · {reason}
              </span>
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-meta text-tertiary">
            {showTrust && <TrustChip status={row.trust} sent={row.sent} />}
            {row.lob.length > 0 && <LobTag values={row.lob} text={lobText(row.lob)} />}
            {topics.length > 0 && <span>{topics.join(", ")}</span>}
            {metaFlags.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Circle aria-hidden className="size-3" />
                {metaFlags.length === 1 ? CLEANUP_LABELS[metaFlags[0] as CleanupFlag] : `${fmt(metaFlags.length)} ${reasonFlag ? "more " : ""}cleanup flags`}
              </span>
            )}
            {row.owner && <span>Expert {actorName(row.owner, names)}</span>}
          </div>
        </div>
        <div className="flex min-w-24 flex-col items-end pt-px text-right tabular-nums @max-xl:mt-1.5 @max-xl:flex-row @max-xl:items-baseline @max-xl:gap-1.5 @max-xl:text-left">
          {/* The same count and words as the table's Used column (D-256). */}
          <Tip text={USED_TIP}>
            <span className="text-body font-medium text-foreground">{row.used ? fmt(row.used) : <span className="text-tertiary">0</span>}</span>
          </Tip>
          <span className="text-meta text-tertiary">{row.used ? `used${lastUsed ? ` · last ${lastUsed}` : ""}` : "not used yet"}</span>
        </div>
      </div>
    </div>
  );
}
