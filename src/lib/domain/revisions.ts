import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";

/**
 * D-655: has the record under this RFP changed since a read was kept? Triggers (drizzle/0132) add one to an
 * RFP's revision on every row written, changed or deleted for it, whoever writes and whether or not an event
 * is recorded, so a kept read can never miss an act. A row that belongs to no RFP moves the team's revision.
 * A read may be kept by revision only when every table it reads is in one of these two lists; each new table
 * needs its triggers in a migration (`revisions.test.ts`), also after a migration that rebuilds a table.
 */
export const REVISED_BY_RFP = [
  "requirements",
  "response_items",
  "package_items",
  "required_artifacts",
  "requirement_gates",
  "portal_checklists",
  "rfp_exhibits",
  "exhibit_ties",
  "rfp_opportunities",
  "workflow_events",
  "document_reads",
  "matrix_notes",
  "requirement_links",
] as const;
export const REVISED_BY_TEAM = ["content_items", "content_item_versions", "people", "domain_owners", "departments", "source_references"] as const;

const client = (db: Db | Tx): BetterSqlite3.Database => {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return (d.$client ?? d.session?.client)!;
};

/** The revision of one RFP's record and of the team's, as one string to compare. One small read. */
export function revisionOf(db: Db | Tx, rfp_id: string): string {
  const row = client(db)
    .prepare("SELECT (SELECT revision FROM record_revisions WHERE scope = ?) AS mine, (SELECT revision FROM record_revisions WHERE scope = 'team') AS team")
    .get(rfp_id) as { mine: number | null; team: number | null };
  return `${row.mine ?? 0}:${row.team ?? 0}`;
}

type Kept = Map<string, { stamp: string; value: unknown }>;
/** On globalThis, because the server loads this module once for pages and once for API routes, each with its own connection. */
const KEPT = Symbol.for("signet.kept_at_revision");
const stores = () => ((globalThis as { [KEPT]?: { files: Map<string, Kept>; memory: WeakMap<BetterSqlite3.Database, Kept> } })[KEPT] ??= { files: new Map(), memory: new WeakMap() });

/** The revision is in the file, so every connection to one file shares what is kept. An in-memory database is its own. */
function keptFor(c: BetterSqlite3.Database): Kept {
  const { files, memory } = stores();
  const onDisk = !c.memory && c.name !== "";
  let kept = onDisk ? files.get(c.name) : memory.get(c);
  if (!kept) {
    kept = new Map();
    if (onDisk) files.set(c.name, kept);
    else memory.set(c, kept);
  }
  return kept;
}

/**
 * `read()` once per revision of the RFP's record, kept by `name` and RFP; one entry each, replaced when it moves.
 * `also` names what else the read depends on: the day, a switch. Every caller shares the value, so none may
 * change it. The revision is read before the work, so a write during the work makes the entry old. Inside a
 * transaction nothing new is kept: a rollback takes the revision back, and a later write would reach the same
 * number with a different record.
 */
export function keptAtRevision<T>(db: Db | Tx, name: string, rfp_id: string, also: string, read: () => T): T {
  const c = client(db);
  const stamp = `${revisionOf(db, rfp_id)}|${also}`;
  const kept = keptFor(c);
  const key = `${name}|${rfp_id}`;
  const hit = kept.get(key);
  if (hit?.stamp === stamp) return hit.value as T;
  const value = read();
  if (!c.inTransaction) kept.set(key, { stamp, value });
  return value;
}
