import { z } from "zod";
import { appHref } from "./markdown";

/**
 * Ask, Drawn (generative UI slice 1): what the panel needs to draw a block `ask_show` filled, kept
 * apart from the fill so the panel loads none of the reads. Pure. The panel draws a stored block
 * only through `blockOf`, which takes the shape apart again, so a turn saved by an older build, or
 * a part nobody should have saved, draws as its `says` line or not at all, never as markup.
 */

/** The kinds of block the panel can draw. Slice 1 has one; the catalog grows a kind at a time. */
export const BLOCK_KINDS = ["table"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/** What a cell holds, as the view returns it (`ColumnType`, lib/ask/view.ts). */
export const COLUMN_TYPES = ["text", "number", "date", "state", "id", "outside"] as const;

/** Text from outside TSI, as `outside()` labels it: kept whole in a cell, never flattened to a string. */
const OutsideCell = z.object({ untrusted: z.literal(true), source: z.string(), text: z.string(), planted_lines_removed: z.number().int().optional() });
export type OutsideCell = z.infer<typeof OutsideCell>;

const Cell = z.union([z.string(), z.number(), OutsideCell, z.null()]);
export type Cell = z.infer<typeof Cell>;

const AppLink = z.string().refine((href) => appHref(href) !== null);

const TableBlock = z.object({
  kind: z.literal("table"),
  title: z.string().max(80),
  /** The page the rows were read from, as it opens. */
  page: z.string(),
  opens: AppLink,
  columns: z.array(z.object({ key: z.string(), label: z.string(), type: z.enum(COLUMN_TYPES) })).min(1),
  rows: z.array(z.object({ href: AppLink.nullable(), cells: z.record(z.string(), Cell) })),
  /** Every row the list holds, of which `rows` are the first. */
  total: z.number().int().min(0),
  /** The block's footer line when a cell quotes outside text: where it came from, and any planted lines left out. */
  quoted: z.string().max(200).nullable(),
  /** The block as one plain sentence: drawn instead when the panel can't draw the block. */
  says: z.string(),
});
export type TableBlock = z.infer<typeof TableBlock>;

/** A block the panel may draw, from `ask_show`'s stored output; null for anything else. */
export function blockOf(output: unknown): TableBlock | null {
  const block = (output as { ok?: unknown; block?: unknown } | null | undefined)?.block;
  const parsed = TableBlock.safeParse(block);
  return parsed.success ? parsed.data : null;
}

/** The plain line a block stands in with when its kind is unknown or it can't be drawn: what the server said it shows. */
export function blockSays(output: unknown): string | null {
  const says = (output as { block?: { says?: unknown } } | null | undefined)?.block?.says;
  return typeof says === "string" && says.trim() ? says : null;
}

export const isOutsideCell = (cell: Cell): cell is OutsideCell => typeof cell === "object" && cell !== null;
