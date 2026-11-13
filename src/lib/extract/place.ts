import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "./outline";

/**
 * D-429. Room for one new row in an RFP's stored order (ordinal), so every row keeps its own number and every
 * page reads the new row where the person put it. The new row takes the number right after the row above it;
 * the rows below move down only as far as they must, as Move does. The changes are written here, and the
 * act's event keeps them so its Undo can put them back (`unplace`).
 */

/** [requirement id, ordinal before, ordinal after]. */
export type OrdinalChange = [string, number, number];

/** Where the new row goes: right under a row, right above one, or after the last row. */
export type Spot = { after: string } | { before: string } | "end";

export interface Room {
  ordinal: number;
  changes: OrdinalChange[];
}

/** Every row of the RFP, removed ones too, in stored order: ordinal, then the order written. */
function stored(db: Db, rfp_id: string) {
  return db
    .select({ id: requirements.requirement_id, ordinal: requirements.ordinal })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal), sql`rowid`)
    .all();
}

/** Makes room at `spot` and returns the new row's ordinal, or null when the row named is not on this RFP. */
export function makeRoom(db: Db, rfp_id: string, spot: Spot): Room | null {
  const rows = stored(db, rfp_id);
  let at = rows.length;
  if (spot !== "end") {
    const i = rows.findIndex((r) => r.id === ("after" in spot ? spot.after : spot.before));
    if (i === -1) return null;
    at = "after" in spot ? i + 1 : i;
  }
  // Right after the row above, or, at the very top, one below the first row's number and never under 0.
  const ordinal = at > 0 ? rows[at - 1].ordinal + 1 : Math.max((rows[0]?.ordinal ?? 1) - 1, 0);
  const changes: OrdinalChange[] = [];
  let prev = ordinal;
  for (const r of rows.slice(at)) {
    const next = r.ordinal > prev ? r.ordinal : prev + 1;
    if (next !== r.ordinal) changes.push([r.id, r.ordinal, next]);
    prev = next;
  }
  for (const [id, , to] of changes) db.update(requirements).set({ ordinal: to }).where(eq(requirements.requirement_id, id)).run();
  return { ordinal, changes };
}

/** An event's recorded changes, or null when it holds none in that shape. */
export function changesOf(v: unknown): OrdinalChange[] | null {
  return Array.isArray(v) && v.every((c) => Array.isArray(c) && c.length === 3 && typeof c[0] === "string" && typeof c[1] === "number" && typeof c[2] === "number") ? (v as OrdinalChange[]) : null;
}

/**
 * Puts back the numbers `makeRoom` changed, for the rows of this RFP that still hold the number it gave them
 * (a row moved since keeps its new place). Returns what it put back, as the reverse changes.
 */
export function unplace(db: Db, rfp_id: string, changes: readonly OrdinalChange[]): OrdinalChange[] {
  const back: OrdinalChange[] = [];
  for (const [id, before, after] of changes) {
    const done = db
      .update(requirements)
      .set({ ordinal: before })
      .where(and(eq(requirements.requirement_id, id), eq(requirements.rfp_id, rfp_id), eq(requirements.ordinal, after)))
      .run();
    if (done.changes) back.push([id, after, before]);
  }
  return back;
}

/**
 * How many of these rows show a "#N" name that the change gave a new number: rows with no number of their own,
 * not headings and not removed. `except`: the rows the act itself placed, which the toast names on its own.
 */
export function renamedRows(db: Db, changes: readonly OrdinalChange[], except: readonly string[] = []): number {
  const ids = changes.map(([id]) => id).filter((id) => !except.includes(id));
  if (!ids.length) return 0;
  return db
    .select({ label: requirements.source_label, kind: requirements.kind, status: requirements.status })
    .from(requirements)
    .where(inArray(requirements.requirement_id, ids))
    .all()
    .filter((r) => !r.label && r.kind !== "heading" && r.status !== REMOVED_STATUS).length;
}

/** The toast's line about those names: after the act, and after its Undo. Empty when no name changed. */
export function renamedLine(n: number, undo = false): string {
  if (!n) return "";
  if (undo) return n === 1 ? " 1 row has its # name back." : ` ${n} rows have their # names back.`;
  return n === 1 ? " 1 other row now has a new # name." : ` ${n} other rows now have new # names.`;
}
