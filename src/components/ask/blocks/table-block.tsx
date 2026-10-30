"use client";

import { Copy, Maximize2 } from "lucide-react";
import { useQueryState } from "nuqs";
import { Component, useEffect, useState, type ReactNode } from "react";
import { TABLES_ROUTE, useInsightsAdd } from "@/components/insights/add-provider";
import { ChartColumn } from "@/components/shell/icons";
import { useZone } from "@/components/shell/zone";
import { Card } from "@/components/tsi/card";
import { StatePill } from "@/components/tsi/state-pill";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { bandCount, isOutsideCell, type Cell, type TableBlock } from "@/lib/ask/block-shape";
import { plannedDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { Action, CopyAction } from "../actions";
import { keepAsk } from "../answer";
import { tableTsv } from "../copy";

/**
 * Ask, Drawn: a list Ask read, drawn as the app's own table under the
 * sentence that answers. Every cell is the server's, typed by the view's declaration: a state is
 * the app's state pill, a day reads in the person's zone, and text from outside TSI keeps the
 * reading face, its column header saying whose words they are and the footer where they came from.
 * Rows are one line each, as every table's are (DESIGN.md Tables), and an empty cell is blank.
 * Links are the verbs: a row opens where the page opens it, and the header opens the page. Copy
 * puts the rows drawn on the clipboard, nothing more. "Open wide" sets the same block on
 * full size's canvas, every column shown: the same rows, never read again.
 */

/** Past the third column, columns drop as the panel narrows, so the table never scrolls sideways. */
const HIDES: Array<TableHide | undefined> = [undefined, undefined, undefined, "xl", "2xl"];

type ColumnType = TableBlock["columns"][number]["type"];

/** Words take the room the other columns leave, one line each; everything else keeps its width. */
const WORDS = new Set<ColumnType>(["text", "outside"]);

type Lines = "one" | "two";

/**
 * A cell's words. In a narrow dock the row's name takes two fifths of the width and wraps to two lines
 * before it clips; the other word columns keep one line. A clipped line shows its whole text on hover
 * (`title`, DESIGN.md: nothing truncates without its words). line-clamp sets its own display, so the
 * two-line class carries no `block`.
 */
function Words({ text, lines, className }: { text: string; lines: Lines; className?: string }) {
  return (
    <span className={cn(lines === "two" ? "line-clamp-2 text-pretty" : "block truncate", className)} title={text}>
      {text}
    </span>
  );
}

function CellView({ cell, type, zone, lines = "one" }: { cell: Cell; type: ColumnType; zone: string; lines?: Lines }) {
  if (cell === null) return null;
  // The buyer's words take the reading face and its size together (DESIGN.md Typography).
  if (isOutsideCell(cell)) return <Words text={cell.text} lines={lines} className="font-reading text-reading" />;
  if (typeof cell === "number") return <>{cell.toLocaleString("en-US")}</>;
  switch (type) {
    case "state":
      return <StatePill state={cell} />;
    case "date":
      return <span className="whitespace-nowrap tabular-nums">{plannedDay(cell, zone)}</span>;
    case "id":
      return <span className="whitespace-nowrap tabular-nums">{cell}</span>;
    default:
      return <Words text={cell} lines={lines} />;
  }
}

/**
 * D-191: the one control that puts this table on the person's Insights, filled again from its page
 * each time Insights opens, and takes it off again. It shows once the app knows which it is, so a
 * table already there never offers a second Add; with Ask's tables off or signed out it isn't drawn.
 * Until the app knows, its place is held empty, so the control lands without moving the header.
 */
function AddToInsights({ turn_id, call, say }: { turn_id: string; call: string; say: (line: string) => void }) {
  const insights = useInsightsAdd();
  // undefined until the server says; false when it couldn't; null when it isn't on Insights; its id when it is.
  const [table, setTable] = useState<string | null | false | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void insights.added(turn_id).then((added) => live && setTable(added ? (added[call] ?? null) : false));
    return () => {
      live = false;
    };
  }, [insights, turn_id, call]);
  if (!insights.on || table === false) return null;
  // The Action's own size (icon-xs), held empty and unseen: nothing a guessed Add would claim.
  if (table === undefined) return <span aria-hidden data-held className="size-6 shrink-0 self-center" />;

  const press = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(TABLES_ROUTE, {
        method: table ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(table ? { table_id: table } : { turn_id, call }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; table_id?: string; message?: string } | null;
      // A table already taken off Insights elsewhere is off it now either way.
      if (table && (body?.ok || res.status === 404)) {
        setTable(null);
        insights.mark(turn_id, call, null);
        say("Removed from Insights.");
      } else if (!table && body?.ok && body.table_id) {
        setTable(body.table_id);
        insights.mark(turn_id, call, body.table_id);
        say("Added to Insights.");
      } else say(body?.message ?? "That did not change. Try again.");
    } catch {
      say("That did not change. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Action label={table ? "Remove from Insights" : "Add to Insights"} onClick={() => void press()} className={table ? "self-center text-foreground" : "self-center"}>
      <ChartColumn />
    </Action>
  );
}

export function TableBlockView({
  block,
  say,
  onWide,
  wide = false,
  add,
  remove,
}: {
  block: TableBlock;
  say: (line: string) => void;
  onWide?: (opener: HTMLElement) => void;
  wide?: boolean;
  /** D-191: the turn and tool call that drew this table, in the person's own conversation; without it, no Add. */
  add?: { turn_id: string; call: string };
  /** D-191: on Insights, the same control, taking the table off. */
  remove?: () => void;
}) {
  const [ask] = useQueryState("ask");
  const zone = useZone();
  const [first, ...rest] = block.columns;
  // Opened wide, no column drops and words take the width they need: the canvas has the room.
  const hides = wide ? [] : HIDES;
  return (
    // The shared card (D-206): the title and how many rows in the band with the table's acts; the rows run to its edges.
    <Card
      title={block.title}
      heading="h3"
      oneRow
      meta={bandCount(block)}
      actions={
        <>
          {/* The rows drawn, as a sheet takes them, on a press. */}
          <CopyAction label="Copy the table" icon={<Copy />} text={() => tableTsv(block, zone)} say={say} className="self-center" />
          {onWide && !wide && (
            <Action label="Open wide" onClick={(e) => onWide(e.currentTarget)} className="self-center">
              <Maximize2 />
            </Action>
          )}
          {add && !wide && <AddToInsights turn_id={add.turn_id} call={add.call} say={say} />}
          {remove && (
            <Action label="Remove from Insights" onClick={remove} className="self-center text-foreground">
              <ChartColumn />
            </Action>
          )}
          {/* "Go to it", as on an act card's band: short enough that the band stays one row in the narrowest dock. */}
          <TextLink href={keepAsk(block.opens, ask)} className="shrink-0 text-meta" aria-label={`Go to it: ${block.title} on ${block.page}`}>
            Go to it
          </TextLink>
        </>
      }
      attrs={{ "aria-label": block.title }}
      className="motion-safe:animate-in motion-safe:fade-in-0"
    >
      {/* Wide, the table takes its whole width and its frame scrolls sideways when the canvas is narrower (ui/table.tsx `scroll`). */}
      <Table inset="card" frameClassName="border-0" className={wide ? "min-w-max" : undefined}>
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
              <TableCell numeric={first.type === "number"} className={WORDS.has(first.type) && !wide ? "w-2/5 max-w-0" : undefined}>
                {row.href ? (
                  <TextLink href={keepAsk(row.href, ask)}>
                    <CellView cell={row.cells[first.key] ?? null} type={first.type} zone={zone} lines={wide ? "one" : "two"} />
                  </TextLink>
                ) : (
                  <CellView cell={row.cells[first.key] ?? null} type={first.type} zone={zone} lines={wide ? "one" : "two"} />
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
      {block.quoted && <p className="border-t border-divider px-4 py-2 text-meta text-pretty text-tertiary">{block.quoted}</p>}
    </Card>
  );
}

/**
 * The space a table takes while its rows are filled: a header and four rows, so nothing jumps when
 * it lands. It holds still: while a turn runs, Ask's dot is the one thing that pulses (DESIGN.md Motion).
 */
export function TableBlockSkeleton() {
  return (
    <Card as="div" attrs={{ "aria-hidden": true }} bodyClassName="flex flex-col gap-2 p-4">
      <div className="h-4 w-2/5 rounded-sm bg-track" />
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-5 w-full rounded-sm bg-track" />
      ))}
    </Card>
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
