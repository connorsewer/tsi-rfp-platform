import type BetterSqlite3 from "better-sqlite3";
import { readInstant, TSI_ZONE, zonedWallToUtc } from "./zone";

/**
 * Before deadline reads go through `readInstant` (primitive obsession PR 3), a read-only count of the stored due times
 * that reading would move: a bare day ("2026-11-17", read today as midnight UTC, after as noon on the RFP's clock) and a
 * wall clock with no offset ("2026-11-17T14:00", read today on the server's clock, after on the RFP's). An instant with
 * an offset or Z reads the same both ways, so it is only counted.
 */

/** The due-time columns whose readers move, and the RFP each row belongs to (its zone is the RFP's `submission_timezone`). */
export const DUE_COLUMNS: ReadonlyArray<{ table: string; column: string; id: string; rfp: string | null }> = [
  { table: "rfp_opportunities", column: "submission_deadline", id: "rfp_id", rfp: "rfp_id" },
  { table: "rfp_opportunities", column: "questions_deadline", id: "rfp_id", rfp: "rfp_id" },
  { table: "rfp_opportunities", column: "next_action_due_at", id: "rfp_id", rfp: "rfp_id" },
  { table: "triage_decision_packages", column: "decision_due_at", id: "decision_package_id", rfp: "rfp_id" },
  { table: "pre_decision_work_authorizations", column: "decision_due_at", id: "authorization_id", rfp: "rfp_id" },
  { table: "project_milestones", column: "planned_at", id: "milestone_id", rfp: "rfp_id" },
  { table: "tasks", column: "start_at", id: "task_id", rfp: "rfp_id" },
  { table: "tasks", column: "due_at", id: "task_id", rfp: "rfp_id" },
  { table: "sme_questions", column: "due_at", id: "sme_question_id", rfp: "rfp_id" },
  { table: "review_requests", column: "due_at", id: "review_id", rfp: "rfp_id" },
  { table: "department_asks", column: "due_at", id: "department_ask_id", rfp: "rfp_id" },
  // A library recheck day: no RFP, so TSI's clock (review-cadence.ts reads it with tsiDayOf).
  { table: "content_items", column: "next_review_due_at", id: "content_item_id", rfp: null },
];

export type DueShape = "instant" | "wall_clock" | "bare_day" | "unreadable";

const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i;
const WALL = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function dueShape(value: string): DueShape {
  const v = value.trim();
  if (INSTANT.test(v)) return "instant";
  if (WALL.test(v)) return "wall_clock";
  if (DAY.test(v)) return "bare_day";
  return "unreadable";
}

export interface MovedRow {
  id: string;
  value: string;
  zone: string | null;
  shape: DueShape;
  /** What `new Date(value)` reads on this process's clock today (the server's), or null when it reads nothing. */
  now: string | null;
  /** What `new Date(value)` reads in a browser on TSI's Eastern clock today, where the page readers run. */
  browser: string | null;
  /** What `readInstant(value, zone)` reads, or null. */
  after: string | null;
  /** How far the moment moves, in hours (after minus now); null when either side reads nothing. */
  hours: number | null;
}

export interface ColumnCount {
  table: string;
  column: string;
  rows: number;
  counts: Record<DueShape, number>;
  /** Rows whose reading moves: every non-instant row. */
  moved: MovedRow[];
  /** The table or column is not on this database (an older schema). */
  missing?: boolean;
}

/**
 * `new Date(value)` in a browser on TSI's clock: a bare day is midnight UTC in every browser; a clock time with no zone is
 * that wall time on the browser's own clock, here Eastern.
 */
function browserRead(value: string, shape: DueShape): string | null {
  const v = value.trim();
  if (shape === "bare_day") return new Date(`${v}T00:00:00Z`).toISOString();
  if (shape === "wall_clock") {
    const [day, time] = v.split(/[T ]/);
    return zonedWallToUtc(day, time, TSI_ZONE).toISOString();
  }
  const at = new Date(v);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

const hasColumn = (db: BetterSqlite3.Database, table: string, column: string): boolean =>
  (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as Array<{ name: string }>).some((c) => c.name === column);

export function countZonelessDues(db: BetterSqlite3.Database): ColumnCount[] {
  return DUE_COLUMNS.map(({ table, column, id, rfp }) => {
    const empty = { table, column, rows: 0, counts: { instant: 0, wall_clock: 0, bare_day: 0, unreadable: 0 }, moved: [] as MovedRow[] };
    if (!hasColumn(db, table, column) || !hasColumn(db, table, id)) return { ...empty, missing: true };
    const join = rfp && table !== "rfp_opportunities" && hasColumn(db, table, rfp);
    const zone = table === "rfp_opportunities" ? "t.submission_timezone" : join ? "r.submission_timezone" : "NULL";
    const rows = db
      .prepare(
        `SELECT t."${id}" AS id, t."${column}" AS value, ${zone} AS zone FROM "${table}" t ${join ? `LEFT JOIN rfp_opportunities r ON r.rfp_id = t."${rfp}"` : ""} WHERE t."${column}" IS NOT NULL AND trim(t."${column}") <> ''`,
      )
      .all() as Array<{ id: string; value: string; zone: string | null }>;
    const out: ColumnCount = { ...empty, rows: rows.length };
    for (const r of rows) {
      const shape = dueShape(r.value);
      out.counts[shape] += 1;
      if (shape === "instant") continue;
      const was = new Date(r.value);
      const now = Number.isNaN(was.getTime()) ? null : was;
      const after = readInstant(r.value, r.zone);
      out.moved.push({ id: r.id, value: r.value, zone: r.zone, shape, now: now?.toISOString() ?? null, browser: browserRead(r.value, shape), after: after?.toISOString() ?? null, hours: now && after ? (after.getTime() - now.getTime()) / 3_600_000 : null });
    }
    return out;
  });
}
