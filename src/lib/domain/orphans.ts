import type Database from "better-sqlite3";

/**
 * Map item 11 (codebase cleanup): before any table is rebuilt to add a foreign key, count the rows
 * that one would refuse today. Reads only. Finds every `…_id` column that names another table's
 * key and has no foreign key of its own, and counts its values that point at nothing.
 */

/**
 * Columns named like ids that point at no single table, by design. `actor_id` is a sign-in name,
 * and the actor can be "system" or an agent key as well as an account.
 */
const NOT_POINTERS = new Set(["actor_id", "correlation_id", "event_id", "task_id", "model_id", "target_id", "related_object_id", "source_object_id", "scope_id"]);
/** Id names more than one table keys on (a practice RFP, an account's person, a fact's steward): the table that owns the id. */
const OWNER: Record<string, string> = { rfp_id: "rfp_opportunities", requirement_id: "requirements", person_id: "people", fact_id: "facts_registry", conversation_id: "ask_conversations", key_id: "agent_keys" };

export interface Pointer {
  table: string;
  column: string;
  target: string;
  targetColumn: string;
}
/** An id column with no foreign key whose table can't be told from its name. */
export interface Unmapped {
  table: string;
  column: string;
}
export interface OrphanCount extends Pointer {
  rows: number;
  orphans: number;
}

type Col = { name: string; pk: number };
type Fk = { from: string };
type Idx = { name: string; unique: number };

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** The app's own tables: not SQLite's, drizzle's, or a search index and the tables it keeps. */
function tables(db: Database.Database): string[] {
  const rows = db.prepare("select name, sql from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all() as { name: string; sql: string }[];
  const virtual = rows.filter((r) => /^create virtual/i.test(r.sql)).map((r) => r.name);
  return rows.map((r) => r.name).filter((n) => !virtual.some((v) => n === v || n.startsWith(`${v}_`)));
}

/** Each column that alone keys a table (its primary key, or a one-column unique index). */
function keys(db: Database.Database, all: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (col: string, table: string) => out.set(col, [...(out.get(col) ?? []), table]);
  for (const t of all) {
    const cols = db.prepare(`pragma table_info(${q(t)})`).all() as Col[];
    const pk = cols.filter((c) => c.pk > 0);
    if (pk.length === 1) add(pk[0].name, t);
    for (const i of db.prepare(`pragma index_list(${q(t)})`).all() as Idx[]) {
      if (!i.unique) continue;
      const on = db.prepare(`pragma index_info(${q(i.name)})`).all() as { name: string }[];
      if (on.length === 1 && on[0].name !== pk[0]?.name) add(on[0].name, t);
    }
  }
  return out;
}

/** The id columns with no foreign key: each with the table it names, or unmapped when its name doesn't say. */
export function pointersWithoutKeys(db: Database.Database): { pointers: Pointer[]; unmapped: Unmapped[] } {
  const all = tables(db);
  const keyed = keys(db, all);
  const names = [...keyed.keys()].sort((a, b) => b.length - a.length);
  const out: Pointer[] = [];
  const unmapped: Unmapped[] = [];
  for (const table of all) {
    const cols = db.prepare(`pragma table_info(${q(table)})`).all() as Col[];
    const withFk = new Set((db.prepare(`pragma foreign_key_list(${q(table)})`).all() as Fk[]).map((f) => f.from));
    for (const c of cols) {
      if (c.pk > 0 || withFk.has(c.name) || !c.name.endsWith("_id") || NOT_POINTERS.has(c.name)) continue;
      // converted_rfp_id names rfp_id, parent_requirement_id names requirement_id: the longest key it ends with.
      const name = names.find((k) => c.name === k || c.name.endsWith(`_${k}`));
      // The owner's own key column (practice_rfps.rfp_id, accounts.person_id) is the id, not a pointer.
      if (name && c.name === name && OWNER[name] === table) continue;
      const owners = name ? (keyed.get(name) ?? []).filter((t) => t !== table || name !== c.name) : [];
      const target = name && OWNER[name] ? OWNER[name] : owners.length === 1 ? owners[0] : null;
      if (target && name) out.push({ table, column: c.name, target, targetColumn: name });
      else unmapped.push({ table, column: c.name });
    }
  }
  return { pointers: out, unmapped };
}

/** For each pointer, how many rows hold a value and how many of those values point at nothing. */
export function countOrphans(db: Database.Database): { counts: OrphanCount[]; unmapped: Unmapped[] } {
  const { pointers, unmapped } = pointersWithoutKeys(db);
  const counts = pointers.map((p) => {
    const rows = (db.prepare(`select count(*) n from ${q(p.table)} where ${q(p.column)} is not null`).get() as { n: number }).n;
    const orphans = (
      db.prepare(`select count(*) n from ${q(p.table)} a where a.${q(p.column)} is not null and not exists (select 1 from ${q(p.target)} b where b.${q(p.targetColumn)} = a.${q(p.column)})`).get() as { n: number }
    ).n;
    return { ...p, rows, orphans };
  });
  return { counts, unmapped };
}
