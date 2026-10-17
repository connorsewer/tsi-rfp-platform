"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

/*
 * The one table (DESIGN.md Tables). Every data table in the app renders through
 * these parts, so row height, header, hover, selection, pane gutters and column dropping match
 * everywhere.
 *
 * - The frame is a size container. Columns drop with `hide` as the frame narrows, so a table fits
 *   its pane instead of scrolling sideways. The frame only scrolls sideways when a table
 *   sets a `min-w-*` on purpose.
 * - `scroll` says what scrolls the table: "x" (default) scrolls sideways inside the frame when a
 *   table sets a `min-w-*`; "pane" makes the frame the pane's scroller, which keeps the header
 *   sticky; "page" leaves scrolling to the page, so a sticky header sticks to the page scroller.
 * - Borders sit on cells, not rows, so a sticky header keeps its rule (border-separate).
 * - `inset="page"` lines the first and last columns up with the page's 28 px gutter (16 on a phone); `inset="card"`
 *   lines them up with a card's header band (16 px), for a table that runs to the card's edges.
 * - Full-width rows (TableGroupRow, TableEmpty) span only the columns on screen. A colspan that
 *   counted a dropped column would make a phantom column that takes a share of the width.
 * - A cell never paints over its neighbour (CELL). A word longer than the cell breaks; whatever else
 *   its contents do when the pane narrows (a date told not to wrap, a pill), they stop at the cell's edge, with an ellipsis where
 *   the line is the cell's own. The clip leaves 4 px past the edge so a focus ring still shows, and
 *   it is `clip`, not `hidden`, so a sticky header keeps sticking. This is the floor, not the fix: a
 *   column that clips at the narrowest pane wraps, truncates on purpose or drops (tests/e2e/narrow.spec.ts).
 */

/** Container widths a column can drop below. Tailwind v4 named container sizes. */
const HIDE = {
  xl: "@max-xl:hidden", // 36rem
  "2xl": "@max-2xl:hidden", // 42rem
  "3xl": "@max-3xl:hidden", // 48rem
  "4xl": "@max-4xl:hidden", // 56rem
  "5xl": "@max-5xl:hidden", // 64rem
  "6xl": "@max-6xl:hidden", // 72rem
  "7xl": "@max-7xl:hidden", // 80rem
} as const

export type TableHide = keyof typeof HIDE

/** Every cell's floor: its contents stop at its edge (see the note at the top). */
const CELL = "overflow-clip [overflow-clip-margin:4px] text-ellipsis wrap-break-word"

const INSET = {
  none: "",
  page: "[&_tr>*:first-child]:pl-4 [&_tr>*:last-child]:pr-4 @xl:[&_tr>*:first-child]:pl-7 @xl:[&_tr>*:last-child]:pr-7",
  card: "[&_tr>*:first-child]:pl-4 [&_tr>*:last-child]:pr-4",
} as const

/** How many columns the header shows right now; null before the first measure. */
const ColumnsShown = React.createContext<number | null>(null)

function countShown(table: HTMLTableElement | null): number | null {
  const row = table?.tHead?.rows[0]
  if (!row) return null
  let n = 0
  for (const cell of Array.from(row.cells)) if (getComputedStyle(cell).display !== "none") n += cell.colSpan
  return n
}

function Table({
  className,
  frameClassName,
  scroll = "x",
  fixed = false,
  inset = "none",
  ref,
  ...props
}: React.ComponentProps<"table"> & {
  frameClassName?: string
  scroll?: "x" | "pane" | "page"
  /** Fixed layout: column widths come from the header cells. */
  fixed?: boolean
  inset?: keyof typeof INSET
}) {
  const tableRef = React.useRef<HTMLTableElement | null>(null)
  const frameRef = React.useRef<HTMLDivElement>(null)
  const [shown, setShown] = React.useState<number | null>(null)
  const [measured, setMeasured] = React.useState(false)
  React.useLayoutEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const measure = () => {
      setShown(countShown(tableRef.current))
      setMeasured(true)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(frame)
    const mo = new MutationObserver(measure)
    if (tableRef.current?.tHead) mo.observe(tableRef.current.tHead, { childList: true, subtree: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [])
  const setTable = React.useCallback(
    (node: HTMLTableElement | null) => {
      tableRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <div
      ref={frameRef}
      data-slot="table-container"
      // Once full-width rows span only the columns on screen; the browser checks read widths after it.
      data-measured={measured || undefined}
      className={cn(
        "@container relative w-full",
        scroll === "pane" ? "min-h-0 flex-1 overflow-auto" : scroll === "x" && "overflow-x-auto",
        frameClassName
      )}
    >
      <ColumnsShown.Provider value={shown}>
      <table
        ref={setTable}
        data-slot="table"
        className={cn(
          "w-full caption-bottom border-separate border-spacing-0 text-table",
          fixed && "table-fixed",
          INSET[inset],
          className
        )}
        {...props}
      />
      </ColumnsShown.Provider>
    </div>
  )
}

function TableHeader({
  className,
  sticky = false,
  ...props
}: React.ComponentProps<"thead"> & { sticky?: boolean }) {
  return (
    <thead
      data-slot="table-header"
      className={cn(sticky && "[&_th]:sticky [&_th]:top-0 [&_th]:z-10", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&>tr:last-child>*]:border-b-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn("bg-surface-subtle [&>tr>*]:border-t [&>tr>*]:border-b-0", className)}
      {...props}
    />
  )
}

function TableRow({
  className,
  selected,
  onOpen,
  onClick,
  ...props
}: React.ComponentProps<"tr"> & {
  /** The row the keyboard cursor or the open detail is on: fill plus a 2 px blue inset. */
  selected?: boolean
  /**
   * Opens the row's detail on a click anywhere in the row. Clicks on links, buttons and inputs keep
   * their own meaning. The row still needs a link or button inside for keyboard users.
   */
  onOpen?: () => void
}) {
  return (
    <tr
      data-slot="table-row"
      data-selected={selected || undefined}
      onClick={(e) => {
        onClick?.(e)
        if (!onOpen || e.defaultPrevented) return
        if ((e.target as HTMLElement).closest("a,button,input,label,select,textarea,[role=checkbox],[role=menu],[role=dialog]")) return
        onOpen()
      }}
      className={cn(
        // Hover promises an act, so only a row that opens something gets it.
        "group/row transition-colors duration-(--dur-1) has-aria-expanded:bg-surface-hover",
        (onOpen || onClick) && "hover:bg-surface-hover",
        "data-selected:bg-surface-selected data-[state=selected]:bg-surface-selected",
        "data-selected:[&>*:first-child]:shadow-[inset_2px_0_0_var(--activity)] data-[state=selected]:[&>*:first-child]:shadow-[inset_2px_0_0_var(--activity)]",
        onOpen && "cursor-pointer",
        className
      )}
      {...props}
    />
  )
}

type CellProps = {
  /** Drop the column when the table's frame is narrower than this size. */
  hide?: TableHide
  /** Right-aligned tabular figures. */
  numeric?: boolean
}

function TableHead({
  className,
  hide,
  numeric,
  scope = "col",
  ...props
}: React.ComponentProps<"th"> & CellProps) {
  return (
    <th
      data-slot="table-head"
      scope={scope}
      className={cn(
        CELL,
        "h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left align-middle text-meta font-normal whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0",
        numeric && "text-right",
        hide && HIDE[hide],
        className
      )}
      {...props}
    />
  )
}

function TableCell({
  className,
  hide,
  numeric,
  top = false,
  ...props
}: React.ComponentProps<"td"> & CellProps & { top?: boolean }) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        CELL,
        "h-(--row-h) border-b border-border px-(--cell-px) py-1.5 [&:has([role=checkbox])]:pr-0",
        top ? "align-top" : "align-middle",
        numeric && "text-right tabular-nums",
        hide && HIDE[hide],
        className
      )}
      {...props}
    />
  )
}

/** A row header cell (`<th scope="row">`) that looks like a body cell. */
function TableRowHead({
  className,
  hide,
  top = false,
  ...props
}: React.ComponentProps<"th"> & CellProps & { top?: boolean }) {
  return (
    <th
      data-slot="table-row-head"
      scope="row"
      className={cn(
        CELL,
        "h-(--row-h) border-b border-border px-(--cell-px) py-1.5 text-left font-normal",
        top ? "align-top" : "align-middle",
        hide && HIDE[hide],
        className
      )}
      {...props}
    />
  )
}

/** A row whose one cell spans every column on screen. */
function TableFullRow({
  className,
  colSpan,
  children,
}: {
  className?: string
  /** Every column the table can show; narrowed to the ones on screen after the first measure. */
  colSpan: number
  children: React.ReactNode
}) {
  const shown = React.useContext(ColumnsShown)
  return (
    <tr data-slot="table-full-row">
      <td colSpan={shown ?? colSpan} className={cn(CELL, "h-(--row-h) border-b border-border px-(--cell-px) py-1.5", className)}>
        {children}
      </td>
    </tr>
  )
}

function TableEmpty({ className, ...props }: React.ComponentProps<typeof TableFullRow>) {
  return <TableFullRow className={cn("border-b-0 py-6 text-muted-foreground", className)} {...props} />
}

/** A group heading inside the body (a day, a policy group), full width. */
function TableGroupRow({
  className,
  colSpan,
  children,
}: {
  className?: string
  colSpan: number
  children: React.ReactNode
}) {
  const shown = React.useContext(ColumnsShown)
  return (
    <tr data-slot="table-group-row">
      <th scope="colgroup" colSpan={shown ?? colSpan} className={cn("border-b border-border bg-surface px-(--cell-px) pt-4 pb-1.5 text-left text-meta font-semibold text-foreground", className)}>
        {children}
      </th>
    </tr>
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-3 text-meta text-muted-foreground", className)}
      {...props}
    />
  )
}

/**
 * A column's norm (DESIGN.md rule 7): the value more than half its rows share, so only the rows that
 * differ stand out. No value holds a majority, no norm: every row keeps its chip.
 */
function usualOf<T>(values: readonly T[]): T | undefined {
  const n = new Map<T, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  let best: T | undefined;
  let most = 0;
  for (const [v, c] of n) if (c > most) [best, most] = [v, c];
  return most * 2 > values.length ? best : undefined;
}

/**
 * A column's norm (rule 7): the value most rows share reads as one quiet word, so the eye goes to
 * the rows that differ, which keep their chip. The word stays, so a screen reader still hears it.
 */
function TableNorm({ usual, word, children }: { usual: boolean; word: string; children: React.ReactNode }) {
  return usual ? <span data-slot="table-norm" className="text-table text-tertiary">{word}</span> : <>{children}</>;
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableRowHead,
  TableCell,
  TableEmpty,
  TableFullRow,
  TableGroupRow,
  TableCaption,
  TableNorm,
  usualOf,
}
