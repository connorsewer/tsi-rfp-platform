import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { keptPerFile } from "@/lib/domain/kept-per-file";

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
  "document_passages",
  "matrix_notes",
  "requirement_links",
] as const;
export const REVISED_BY_TEAM = ["content_items", "content_item_versions", "people", "domain_owners", "departments", "source_references"] as const;

const client = (db: Db | Tx): BetterSqlite3.Database => {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return (d.$client ?? d.session?.client)!;
};

/** The revision of one RFP's record, of its outline (D-656: the only one passages move) and of the team's, as one string to compare. One small read. */
export function revisionOf(db: Db | Tx, rfp_id: string): string {
  return revisionsOf(db, [rfp_id])[0];
}

function revisionsOf(db: Db | Tx, rfp_ids: readonly string[]): string[] {
  const rows = client(db)
    .prepare(
      "SELECT coalesce((SELECT revision FROM record_revisions WHERE scope = value), 0) || ':' || coalesce((SELECT revision FROM record_revisions WHERE scope = 'outline:' || value), 0) || ':' || coalesce((SELECT revision FROM record_revisions WHERE scope = 'team'), 0) AS stamp FROM json_each(?) ORDER BY key",
    )
    .all(JSON.stringify(rfp_ids)) as { stamp: string }[];
  return rows.map((r) => r.stamp);
}

/** `read()` once for each `stamp`, a number from the file. Inside a transaction a kept value may be given back, and nothing new is kept. */
function keptAt<T>(db: Db | Tx, key: string, stamp: string, read: () => T): T {
  const kept = keptPerFile(db, "at_revision", () => new Map<string, { stamp: string; value: unknown }>());
  const hit = kept.get(key);
  if (hit?.stamp === stamp) return hit.value as T;
  const value = read();
  if (!client(db).inTransaction) kept.set(key, { stamp, value });
  return value;
}

/**
 * `read()` once per revision of the RFP's record, kept by `name` and RFP; one entry each, replaced when it moves.
 * `also` names what else the read depends on: the day, a switch. Every caller shares the value, so none may
 * change it. The revision is read before the work, so a write during the work makes the entry old. Inside a
 * transaction nothing new is kept: a rollback takes the revision back, and a later write would reach the same
 * number with a different record. `keptForEach` does it for several RFPs, so a press on one reads only that one again.
 */
export const keptAtRevision = <T>(db: Db | Tx, name: string, rfp_id: string, also: string, read: () => T): T =>
  keptAt(db, `${name}|${rfp_id}`, `${revisionOf(db, rfp_id)}|${also}`, read);

export function keptForEach<T>(db: Db | Tx, name: string, rfp_ids: readonly string[], read: (rfp_id: string) => T): T[] {
  const stamps = revisionsOf(db, rfp_ids);
  return rfp_ids.map((id, i) => keptAt(db, `${name}|${id}`, `${stamps[i]}|`, () => read(id)));
}

/**
 * D-656: the columns of `requirements` that make an RFP's outline, meaning its rows' order, headings, labels and
 * files. The outline's number (drizzle/0133) moves when one of them really changes, when a row is added, taken off
 * or put back, and when a passage of the RFP is written or deleted, since a row's file comes from its passages.
 * An answer, a gate or a writer never moves it. `source_references` is read too and has no trigger: a citation
 * is written before the row that names it and goes only with that row or its RFP.
 */
export const OUTLINE_COLUMNS = ["rfp_id", "ordinal", "kind", "heading_level", "heading_level_by", "source_label", "requirement_text", "passage_ids", "source_reference_ids", "status"] as const;

/** `read()` once per number of the RFP's outline, by the rules of `keptAtRevision`. It may read only the outline. */
export function keptAtOutline<T>(db: Db | Tx, name: string, rfp_id: string, read: () => T): T {
  const row = client(db).prepare("SELECT revision FROM record_revisions WHERE scope = ?").get(`outline:${rfp_id}`) as { revision: number } | undefined;
  return keptAt(db, `outline|${name}|${rfp_id}`, String(row?.revision ?? 0), read);
}

/** `read()` once per revision of the team's record, by the rules of `keptAtRevision`. It may read only `REVISED_BY_TEAM`. */
export function keptAtTeam<T>(db: Db | Tx, name: string, read: () => T): T {
  const row = client(db).prepare("SELECT revision FROM record_revisions WHERE scope = 'team'").get() as { revision: number } | undefined;
  return keptAt(db, `team|${name}`, String(row?.revision ?? 0), read);
}
