"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Tip } from "@/components/tsi/tip"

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
 * - `stack` (D-286): on a phone (a screen under 40rem, not a narrow pane: a table beside the RFP's pages stays a
 *   table), the header goes and each row reads as a block, as Linear's
 *   list does on a phone: the `stack="lead"` cell on top (the label and the row's state), `stack="body"` under it at
 *   the phone's content size, `stack="meta"` under that. `stack="pick"` holds the row's box at its start and
 *   shows only while rows are being picked (`picking`); `stack="end"` holds one act at the row's end; every other cell drops there.
 * - A column's norm (plan PR 7, ruling C16): the value most rows share is said once, in one plain line over the rows at
 *   every width (`Table norms`, D-332 X-22), and again in the header's tooltip (`TableHead norm`, Connor 10-26), so a sighted
 *   reader on a computer is not left with an empty column and a word only a hover shows.
 *   A row with a value that needs nothing done draws a blank cell (`TableNorm quiet`), keeping the word for a screen
 *   reader. A value that asks for attention ("Unreviewed", "Not confirmed") is never a silent blank: the count line
 *   names it with its count ("72 unreviewed", D-332 L-18, D-357), or it keeps its word on every row. A column whose rows all
 *   match drops, and the page's count line says so (`columnNorm`). tests/e2e/norm.ts is the backstop.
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

/** The norm line starts where the first column's words do. */
const CAPTION_INSET = { none: "", page: "px-4 @xl:px-7", card: "px-4" } as const

/**
 * D-286 phone rows: what each part of a `stack` table is on a phone (`max-sm`, the screen). Content and meta take the
 * phone ramp's sizes from the scale itself (content 15/22, meta 14/20, PR 6); the body keeps the reading size.
 */
const STACKED = {
  table: "max-sm:block",
  thead: "max-sm:hidden",
  tbody: "max-sm:block",
  row: "max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:border-b max-sm:border-border max-sm:px-4 max-sm:py-3 max-sm:data-selected:shadow-[inset_2px_0_0_var(--activity)]",
  // Every cell: its own size, no rule or padding of its own (the row has them), and the full width a table cell's
  // `max-w-0` would take away.
  cell: "max-sm:h-auto max-sm:max-w-none max-sm:border-0 max-sm:p-0! max-sm:shadow-none!",
  lead: "max-sm:col-start-2 max-sm:block max-sm:text-body",
  body: "max-sm:col-start-2 max-sm:mt-1 max-sm:block max-sm:text-(length:--text-reading) max-sm:leading-[22px]",
  meta: "max-sm:col-start-2 max-sm:mt-1 max-sm:block max-sm:text-meta max-sm:text-muted-foreground",
  // The box shows only while rows are picked: the table says so with `data-picking`, so a pick starting or ending
  // changes one attribute, not every cell (a context change drew every cell again, about 0.5 s on 750 rows). The rule
  // matches any picking table above the cell, so never put a stacked table inside one that picks.
  pick: "max-sm:col-start-1 max-sm:row-span-3 max-sm:row-start-1 max-sm:hidden max-sm:in-data-picking:block max-sm:pr-3! max-sm:pt-0.5!",
  // A row's one act at its end, beside the label and words (D-523's tick); a table with none keeps the column empty.
  end: "max-sm:col-start-3 max-sm:row-span-3 max-sm:row-start-1 max-sm:block max-sm:-mt-1.5! max-sm:-mr-2! max-sm:pl-2!",
  drop: "max-sm:hidden",
  // A full-width row (a group heading, an opened note, the empty line) keeps the phone's whole width, not a shrunk table's.
  // A full row (a note, a set's heading) takes the height its words need on a phone: a fixed row height clipped a wrapped line.
  full: "max-sm:block max-sm:h-auto max-sm:w-full",
} as const

export type TableStack = "lead" | "body" | "meta" | "pick" | "end"

/** A `stack` table, and whether its rows are being picked (the boxes show on a phone only then). */
const Stacked = React.createContext(false)

/** How many columns the header shows right now; null before the first measure. */
const ColumnsShown = React.createContext<number | null>(null)

function countShown(table: HTMLTableElement | null): number | null {
  const row = table?.tHead?.rows[0]
  if (!row) return null
  let n = 0
  for (const cell of Array.from(row.cells)) if (getComputedStyle(cell).display !== "none") n += cell.colSpan
  // A stacked table hides its header on a phone; its full-width rows keep the count they were given.
  return n || null
}

function Table({
  className,
  frameClassName,
  scroll = "x",
  fixed = false,
  inset = "none",
  stack = false,
  picking = false,
  norms,
  children,
  ref,
  ...props
}: React.ComponentProps<"table"> & {
  frameClassName?: string
  scroll?: "x" | "pane" | "page"
  /** Fixed layout: column widths come from the header cells. */
  fixed?: boolean
  inset?: keyof typeof INSET
  /** Phone rows on a phone (see the note at the top); cells say where they go with `stack`. */
  stack?: boolean
  /** Rows are being picked: a stacked row shows its box. */
  picking?: boolean
  /** The norms the header says (`TableHead norm`), said once in a line over the rows at every width. */
  norms?: ReadonlyArray<{
    column: string
    usual: string
    /** The line in a page's own words, in place of "<column> is <usual> unless the row shows a different value". */
    say?: string
    /** Said only on a phone row (`max-sm`), for a value the phone row leaves out where it is usual while the wide row draws its column (L-34). */
    narrow?: boolean
  }>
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
        // Named, so a cell inside its own container can still ask how wide the table is (`@max-2xl/table:`).
        "@container/table relative w-full",
        scroll === "pane" ? "min-h-0 flex-1 overflow-auto" : scroll === "x" && "overflow-x-auto",
        frameClassName
      )}
    >
      <ColumnsShown.Provider value={shown}>
      <Stacked.Provider value={!!stack}>
      <table
        ref={setTable}
        data-slot="table"
        className={cn(
          "w-full caption-bottom border-separate border-spacing-0 text-table",
          fixed && "table-fixed",
          INSET[inset],
          stack && STACKED.table,
          className
        )}
        data-picking={(stack && picking) || undefined}
        {...props}
      >
        {norms && norms.length > 0 && (
          <caption data-slot="table-norms" className={cn("pt-2 pb-1 text-left text-meta text-muted-foreground [caption-side:top]", CAPTION_INSET[inset], stack && "max-sm:block", norms.every((n) => n.narrow) && "hidden max-sm:block")}>
            {/* The phone-only norms come last, so a wide row's line never starts with a separator. */}
            {[...norms.filter((n) => !n.narrow), ...norms.filter((n) => n.narrow)].map((n, i) => (
              <span key={n.column} className={n.narrow ? "hidden max-sm:inline" : undefined}>
                {i > 0 && " · "}
                {n.say ?? `${n.column} is ${n.usual} unless the row shows a different value`}
              </span>
            ))}
          </caption>
        )}
        {children}
      </table>
      </Stacked.Provider>
      </ColumnsShown.Provider>
    </div>
  )
}

function TableHeader({
  className,
  sticky = false,
  ...props
}: React.ComponentProps<"thead"> & { sticky?: boolean }) {
  const stacked = React.useContext(Stacked)
  return (
    <thead
      data-slot="table-header"
      className={cn(sticky && "[&_th]:sticky [&_th]:top-0 [&_th]:z-10", stacked && STACKED.thead, className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  const stacked = React.useContext(Stacked)
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&>tr:last-child>*]:border-b-0", stacked && STACKED.tbody, className)}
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
  const stacked = React.useContext(Stacked)
  return (
    <tr
      data-slot="table-row"
      data-selected={selected || undefined}
      onClick={(e) => {
        onClick?.(e)
        if (!onOpen || e.defaultPrevented) return
        // A choice in a picker's list (a select's option, in a portal) bubbles to the row in React's tree, so it is excluded too.
        if ((e.target as HTMLElement).closest("a,button,input,label,select,textarea,[role=checkbox],[role=menu],[role=dialog],[role=listbox],[role=option]")) return
        onOpen()
      }}
      className={cn(
        // Hover promises an act, so only a row that opens something gets it.
        "group/row transition-colors duration-(--dur-1) has-aria-expanded:bg-surface-hover",
        (onOpen || onClick) && "hover:bg-surface-hover",
        "data-selected:bg-surface-selected data-[state=selected]:bg-surface-selected",
        "data-selected:[&>*:first-child]:shadow-[inset_2px_0_0_var(--activity)] data-[state=selected]:[&>*:first-child]:shadow-[inset_2px_0_0_var(--activity)]",
        onOpen && "cursor-pointer",
        stacked && STACKED.row,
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
  norm,
  contentWidth,
  children,
  ...props
}: React.ComponentProps<"th"> & CellProps & {
  /** The column's usual value, said once here; its rows draw only what differs (see the note at the top). */
  norm?: string
  /**
   * The width class names the room for the column's contents (its longest value), not counting padding. The padding is
   * added on top, so a column that ends the row, and so takes the page inset, does not cut its longest value (L-34).
   */
  contentWidth?: boolean
}) {
  // Connor 10-26: the usual value shows in the shared tooltip, so the header stays one line; a screen reader hears it as
  // the header's description, not on every cell. The header takes a Tab stop so the keyboard opens that tooltip too.
  return (
    <Tip describes text={norm ? `Usually ${norm}` : undefined}>
      <th
        data-slot="table-head"
        data-norm={norm ? "" : undefined}
        tabIndex={norm ? 0 : undefined}
        scope={scope}
        className={cn(
          CELL,
          "h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left align-middle text-meta font-normal whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0",
          norm && "outline-none focus-visible:focus-ring focus-visible:-outline-offset-2",
          numeric && "text-right",
          contentWidth && "box-content",
          hide && HIDE[hide],
          className
        )}
        {...props}
      >
        {children}
      </th>
    </Tip>
  )
}

function TableCell({
  className,
  hide,
  numeric,
  top = false,
  stack,
  ...props
}: React.ComponentProps<"td"> & CellProps & {
  top?: boolean
  /** In a `stack` table, where this cell goes in a phone row; a cell without one drops there. */
  stack?: TableStack
}) {
  const stacked = React.useContext(Stacked)
  return (
    <td
      data-slot="table-cell"
      className={cn(
        CELL,
        "h-(--row-h) border-b border-border px-(--cell-px) py-1.5 [&:has([role=checkbox])]:pr-0",
        top ? "align-top" : "align-middle",
        numeric && "text-right tabular-nums",
        hide && HIDE[hide],
        stacked && [STACKED.cell, stack ? STACKED[stack] : STACKED.drop],
        className
      )}
      data-stack={stacked && stack ? stack : undefined}
      {...props}
    />
  )
}

/** A row header cell (`<th scope="row">`) that looks like a body cell. */
function TableRowHead({
  className,
  hide,
  top = false,
  stack,
  ...props
}: React.ComponentProps<"th"> & CellProps & { top?: boolean; /** As `TableCell stack`; in a stacked table a row head with none is the row's lead, so it never drops. */ stack?: TableStack }) {
  const stacked = React.useContext(Stacked)
  const place = stack ?? (stacked ? "lead" : undefined)
  return (
    <th
      data-slot="table-row-head"
      scope="row"
      className={cn(
        CELL,
        "h-(--row-h) border-b border-border px-(--cell-px) py-1.5 text-left font-normal",
        top ? "align-top" : "align-middle",
        hide && HIDE[hide],
        stacked && [STACKED.cell, place ? STACKED[place] : STACKED.drop],
        className
      )}
      data-stack={stacked && place ? place : undefined}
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
  const stacked = React.useContext(Stacked)
  return (
    <tr data-slot="table-full-row" className={cn(stacked && STACKED.full)}>
      <td colSpan={shown ?? colSpan} className={cn(CELL, "h-(--row-h) border-b border-border px-(--cell-px) py-1.5", stacked && STACKED.full, className)}>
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
  ...props
}: Omit<React.ComponentProps<"tr">, "children"> & {
  colSpan: number
  children: React.ReactNode
}) {
  const shown = React.useContext(ColumnsShown)
  const stacked = React.useContext(Stacked)
  return (
    <tr data-slot="table-group-row" {...props} className={cn(stacked && STACKED.full)}>
      <th scope="colgroup" colSpan={shown ?? colSpan} className={cn("border-b border-border bg-surface px-(--cell-px) pt-4 pb-1.5 text-left text-meta font-semibold text-foreground", stacked && STACKED.full, className)}>
        {children}
      </th>
    </tr>
  )
}

/** An empty row of a set height that stands for rows not drawn. */
function TableGapRow({ height, colSpan }: { height: number; colSpan: number }) {
  const shown = React.useContext(ColumnsShown)
  return (
    <tr aria-hidden data-slot="table-gap-row">
      <td colSpan={shown ?? colSpan} style={{ height }} className="p-0" />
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
 * A column's norm, for one column of rows: the usual value, whether a usual row draws blank (`quietWhenUsual`: the value
 * needs nothing done), and whether the column drops because every row matches. Say a dropped column's value in the
 * page's count line.
 */
function columnNorm<T>(values: readonly T[], { quietWhenUsual }: { quietWhenUsual: boolean }) {
  const usual = usualOf(values);
  const every = values.length > 0 && values.every((v) => v === values[0]);
  return { usual, quiet: quietWhenUsual && usual !== undefined, drop: every };
}

/** Where a `TableUnder` line shows: below the container size its columns drop at (literal classes, so Tailwind sees them). */
const UNDER = {
  xl: "@xl:hidden",
  "2xl": "@2xl:hidden",
  "3xl": "@3xl:hidden",
  "4xl": "@4xl:hidden",
  "5xl": "@5xl:hidden",
  "6xl": "@6xl:hidden",
  "7xl": "@7xl:hidden",
} as const satisfies Record<TableHide, string>

/**
 * The phone row of a table that stays a table (tables.md › Phone row, D-449): once the pane is narrower than `below`, the
 * cells that dropped come under the row's name as one line of quiet meta, in column order, wrapping as words do. A picker
 * keeps its own words there, so nothing beside the name needs a fixed width to stay whole. Its parts keep at least 8 px
 * apart across (16 px less a picker's 4 px pull) and down, so two 44 px press areas never touch. It goes inside the name cell.
 */
function TableUnder({ below = "xl", className, ...props }: React.ComponentProps<"div"> & { below?: TableHide }) {
  return <div data-slot="table-under" className={cn("flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-meta font-normal text-muted-foreground", UNDER[below], className)} {...props} />
}

/**
 * A column's norm (rule 7): a row with the usual value draws nothing when it needs nothing done (`quiet`, said once in the
 * header), or one quiet word when it asks for attention, so the eye goes to the rows that differ, which keep their chip.
 * Either way the word is there for a screen reader.
 */
function TableNorm({ usual, word, quiet = false, children }: { usual: boolean; word: string; quiet?: boolean; children: React.ReactNode }) {
  if (!usual) return <>{children}</>;
  return <span data-slot="table-norm" className={quiet ? "sr-only" : "text-table text-tertiary"}>{word}</span>;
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
  TableGapRow,
  TableGroupRow,
  TableCaption,
  TableNorm,
  TableUnder,
  columnNorm,
  usualOf,
}
