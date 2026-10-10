"use client";

import { Copy, Maximize2 } from "lucide-react";
import { useQueryState } from "nuqs";
import { Component, type ReactNode } from "react";
import { useZone } from "@/components/shell/zone";
import { StatePill } from "@/components/tsi/state-pill";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { isOutsideCell, type Cell, type TableBlock } from "@/lib/ask/block-shape";
import { plannedDay } from "@/lib/format/date";
import { Action, CopyAction } from "../actions";
import { keepAsk } from "../answer";
import { tableTsv } from "../copy";

/**
 * Ask, Drawn (generative UI slice 1): a list Ask read, drawn as the app's own table under the
 * sentence that answers. Every cell is the server's, typed by the view's declaration: a state is
 * the app's state pill, a day reads in the person's zone, and text from outside TSI keeps the
 * reading face, its column header saying whose words they are and the footer where they came from.
 * Rows are one line each, as every table's are (DESIGN.md Tables), and an empty cell is blank.
 * Links are the verbs: a row opens where the page opens it, and the header opens the page. Copy
 * puts the rows drawn on the clipboard, nothing more (R7). "Open wide" (R9) sets the same block on
 * full size's canvas, every column shown: the same rows, never read again.
 */

/** Past the third column, columns drop as the panel narrows, so the table never scrolls sideways. */
const HIDES: Array<TableHide | undefined> = [undefined, undefined, undefined, "xl", "2xl"];

type ColumnType = TableBlock["columns"][number]["type"];

/** Words take the room the other columns leave, one line each; everything else keeps its width. */
const WORDS = new Set<ColumnType>(["text", "outside"]);

function CellView({ cell, type, zone }: { cell: Cell; type: ColumnType; zone: string }) {
  if (cell === null) return null;
  // The buyer's words take the reading face and its size together (DESIGN.md Typography).
  if (isOutsideCell(cell)) return <span className="block truncate font-reading text-reading">{cell.text}</span>;
  if (typeof cell === "number") return <>{cell.toLocaleString("en-US")}</>;
  switch (type) {
    case "state":
      return <StatePill state={cell} />;
    case "date":
      return <span className="whitespace-nowrap tabular-nums">{plannedDay(cell, zone)}</span>;
    case "id":
      return <span className="whitespace-nowrap tabular-nums">{cell}</span>;
    default:
      return <span className="block truncate">{cell}</span>;
  }
}

export function TableBlockView({ block, say, onWide, wide = false }: { block: TableBlock; say: (line: string) => void; onWide?: (opener: HTMLElement) => void; wide?: boolean }) {
  const [ask] = useQueryState("ask");
  const zone = useZone();
  const [first, ...rest] = block.columns;
  // Opened wide, no column drops and words take the width they need: the canvas has the room.
  const hides = wide ? [] : HIDES;
  return (
    <section aria-label={block.title} className="flex flex-col rounded-md border border-border motion-safe:animate-in motion-safe:fade-in-0">
      <header className="flex items-baseline gap-2 rounded-t-md border-b border-border bg-surface-subtle px-2.5 py-2">
        <h3 className="min-w-0 flex-1 text-table font-semibold text-pretty">{block.title}</h3>
        {/* R7 §5: the rows drawn, as a sheet takes them, on a press. */}
        <CopyAction label="Copy the table" icon={<Copy />} text={() => tableTsv(block, zone)} say={say} className="self-center" />
        {onWide && !wide && (
          <Action label="Open wide" onClick={(e) => onWide(e.currentTarget)} className="self-center">
            <Maximize2 />
          </Action>
        )}
        <TextLink href={keepAsk(block.opens, ask)} className="shrink-0 text-meta">
          Open on the page
        </TextLink>
      </header>
      {/* Wide, the table takes its whole width and its frame scrolls sideways when the canvas is narrower (ui/table.tsx `scroll`). */}
      <Table frameClassName="border-0" className={wide ? "min-w-max" : undefined}>
        <TableCaption className="sr-only">
          {block.title}, from {block.page}
        </TableCaption>
        <TableHeader>
          <TableRow>
            {block.columns.map((c, i) => (
              <TableHead key={c.key} hide={hides[i]} numeric={c.type === "number"}>
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {block.rows.map((row, r) => (
            <TableRow key={r}>
              <TableCell numeric={first.type === "number"} className={WORDS.has(first.type) && !wide ? "max-w-0" : undefined}>
                {row.href ? (
                  <TextLink href={keepAsk(row.href, ask)}>
                    <CellView cell={row.cells[first.key] ?? null} type={first.type} zone={zone} />
                  </TextLink>
                ) : (
                  <CellView cell={row.cells[first.key] ?? null} type={first.type} zone={zone} />
                )}
              </TableCell>
              {rest.map((c, i) => (
                <TableCell key={c.key} hide={hides[i + 1]} numeric={c.type === "number"} className={WORDS.has(c.type) && !wide ? "max-w-0" : undefined}>
                  <CellView cell={row.cells[c.key] ?? null} type={c.type} zone={zone} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <footer className="flex flex-wrap gap-x-2.5 gap-y-1 border-t border-border px-2.5 py-1.5 text-meta text-tertiary">
        <span className="tabular-nums">{block.rows.length === block.total ? `All ${block.total}` : `${block.rows.length} of ${block.total}`}</span>
        {block.quoted && <span className="text-pretty">{block.quoted}</span>}
      </footer>
    </section>
  );
}

/**
 * The space a table takes while its rows are filled: a header and four rows, so nothing jumps when
 * it lands. It holds still: while a turn runs, Ask's dot is the one thing that pulses (DESIGN.md Motion).
 */
export function TableBlockSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-2 rounded-md border border-border p-2.5">
      <div className="h-4 w-2/5 rounded-sm bg-track" />
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-5 w-full rounded-sm bg-track" />
      ))}
    </div>
  );
}

/** What stands in for a block the panel can't draw: the server's own sentence, and the page it came from. */
export function BlockSays({ says, opens }: { says: string; opens?: string | null }) {
  const [ask] = useQueryState("ask");
  return (
    <p className="text-table text-pretty text-muted-foreground">
      {says}
      {opens && (
        <>
          {" "}
          <TextLink inline href={keepAsk(opens, ask)}>
            Open on the page
          </TextLink>
        </>
      )}
    </p>
  );
}

/** One block's error stops at the block: its sentence draws instead, and the rest of the answer stays. */
export class BlockBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
