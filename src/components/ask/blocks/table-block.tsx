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
 * Ask, Drawn: a list Ask read, as the app's own table. Every cell is the server's, typed by the view's declaration;
 * outside text keeps the reading face and says whose words they are. "Open wide" shows the same rows, never read again.
 */

/** So the table never scrolls sideways. */
const HIDES: Array<TableHide | undefined> = [undefined, undefined, undefined, "xl", "2xl"];

type ColumnType = TableBlock["columns"][number]["type"];

const WORDS = new Set<ColumnType>(["text", "outside"]);

type Lines = "one" | "two";

/** A clipped line shows its whole text on hover (DESIGN.md). line-clamp sets its own display, so no `block`. */
function Words({ text, lines, className }: { text: string; lines: Lines; className?: string }) {
  return (
    <span className={cn(lines === "two" ? "line-clamp-2 text-pretty" : "block truncate", className)} title={text}>
      {text}
    </span>
  );
}

function CellView({ cell, type, zone, lines = "one" }: { cell: Cell; type: ColumnType; zone: string; lines?: Lines }) {
  if (cell === null) return null;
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

/** D-191. Its place is held empty until the app knows, so the control lands without moving the header. */
function AddToInsights({ turn_id, call, say }: { turn_id: string; call: string; say: (line: string) => void }) {
  const insights = useInsightsAdd();
  // undefined until the server says; false when it couldn't; null when not on Insights; its id when it is.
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
  /** D-191: without it, no Add. */
  add?: { turn_id: string; call: string };
  remove?: () => void;
}) {
  const [ask] = useQueryState("ask");
  const zone = useZone();
  const [first, ...rest] = block.columns;
  const hides = wide ? [] : HIDES;
  return (
    // D-206.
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

/** Holds still: while a turn runs, Ask's dot is the one thing that pulses (DESIGN.md Motion). */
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

/** One block's error stops at the block; the rest of the answer stays. */
export class BlockBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
