/**
 * `npx tsx scripts/fix-response-versions.ts [--apply] [--actor connor.laughlin]`
 *
 * Two saves of one answer could once both write the same version number.
 * The versions migration (response_versions_unique) adds a unique index on response_items (requirement_id, version); before it
 * does, it moves every second row of a pair to the next free version for that question, so the
 * index can't fail on live data. This script is the readable side of that fix:
 *
 * - Without `--apply` it prints every (question, version) held by more than one row, which row
 *   keeps the number (the oldest, by created_at then rowid) and where each other one moves.
 *   It writes nothing.
 * - With `--apply` it makes those moves itself, the same way the migration would, and records
 *   one `response_item.renumbered` event per move. Rows the migration already moved have a note
 *   in their change_history but no event; `--apply` records theirs too.
 *
 * It opens the database without running migrations (openDb would apply it first, and the
 * preview would find nothing). No model is called.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { recordEvent } from "@/lib/domain/events";
import * as schema from "@/lib/domain/schema";
import { registerEmailKey } from "@/lib/people/email-sql";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const actor = flag("actor") || "scripts.fixResponseVersions";
const MIGRATION_ACTOR = "migration.response_versions_unique";

interface Move {
  rid: number;
  response_item_id: string;
  rfp_id: string;
  requirement_id: string;
  source_label: string | null;
  from_version: number;
  to_version: number;
  created_at: string;
  status: string;
  kept_response_item_id: string;
}

/** The same plan as the versions migration (response_versions_unique): oldest row of a pair keeps its number, the rest go past the highest, in order. */
const PLAN = `
  WITH ranked AS (
    SELECT ri.rowid AS rid, ri.response_item_id, ri.rfp_id, ri.requirement_id, ri.version, ri.created_at, ri.status,
      ROW_NUMBER() OVER (PARTITION BY ri.requirement_id, ri.version ORDER BY ri.created_at, ri.rowid) AS pos,
      FIRST_VALUE(ri.response_item_id) OVER (PARTITION BY ri.requirement_id, ri.version ORDER BY ri.created_at, ri.rowid) AS kept_response_item_id,
      MAX(ri.version) OVER (PARTITION BY ri.requirement_id) AS top
    FROM response_items ri
  )
  SELECT r.rid, r.response_item_id, r.rfp_id, r.requirement_id, q.source_label, r.version AS from_version,
    r.top + ROW_NUMBER() OVER (PARTITION BY r.requirement_id ORDER BY r.version, r.created_at, r.rid) AS to_version,
    r.created_at, r.status, r.kept_response_item_id
  FROM ranked r LEFT JOIN requirements q ON q.requirement_id = r.requirement_id
  WHERE r.pos > 1
  ORDER BY r.rfp_id, r.requirement_id, r.version, r.created_at, r.rid`;

/** Rows the versions migration moved that have no renumbered event yet. */
const MIGRATED = `
  SELECT ri.response_item_id, ri.rfp_id, ri.requirement_id, q.source_label, ri.version AS to_version,
    json_extract(h.value, '$.from_version') AS from_version, json_extract(h.value, '$.at') AS at
  FROM response_items ri
  JOIN json_each(CASE WHEN json_valid(ri.change_history) THEN ri.change_history ELSE '[]' END) h
  LEFT JOIN requirements q ON q.requirement_id = ri.requirement_id
  WHERE json_extract(h.value, '$.actor_id') = ?
    AND NOT EXISTS (SELECT 1 FROM workflow_events e WHERE e.related_object_id = ri.response_item_id AND e.event_type = 'response_item.renumbered')
  ORDER BY ri.rfp_id, ri.requirement_id, ri.version`;

function main() {
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  const sqlite = new Database(file, { fileMustExist: true });
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(registerEmailKey(sqlite), { schema });

  const indexed = !!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'response_items_req_version_idx'").get();
  const moves = sqlite.prepare(PLAN).all() as Move[];
  const migrated = sqlite.prepare(MIGRATED).all(MIGRATION_ACTOR) as Array<Omit<Move, "rid" | "created_at" | "status" | "kept_response_item_id"> & { at: string }>;
  const label = (m: { source_label: string | null; requirement_id: string }) => m.source_label || m.requirement_id;

  const out: string[] = [`# Answer versions ${apply ? "(applied)" : "(preview: nothing written)"}`, ""];
  out.push(`${file}: the unique index on (question, version) is ${indexed ? "in place (the versions migration has run)" : "not in place yet (the versions migration hasn't run)"}.`, "");
  if (!moves.length) out.push("No two rows share a version of one answer.", "");
  else {
    out.push(`${moves.length} ${moves.length === 1 ? "row shares" : "rows share"} a version number with an older row and ${apply ? "moved" : "would move"}:`, "");
    for (const m of moves) {
      out.push(`- RFP ${m.rfp_id}, question ${label(m)}: version ${m.from_version} (${m.status}, saved ${m.created_at}) ${apply ? "is now" : "becomes"} version ${m.to_version}. ${m.kept_response_item_id} keeps version ${m.from_version}.`);
    }
    out.push("");
  }
  if (migrated.length) {
    out.push(`${migrated.length} ${migrated.length === 1 ? "row was" : "rows were"} moved by the versions migration with no event ${apply ? "until now" : "yet"}:`, "");
    for (const m of migrated) out.push(`- RFP ${m.rfp_id}, question ${label(m)}: version ${m.from_version} became version ${m.to_version} (${m.at}).`);
    out.push("");
  }

  if (apply && (moves.length || migrated.length)) {
    sqlite.transaction(() => {
      const at = new Date().toISOString();
      const setVersion = sqlite.prepare(
        `UPDATE response_items SET version = ?, change_history = json_insert(CASE WHEN json_valid(change_history) THEN change_history ELSE '[]' END, '$[#]', json_object('at', ?, 'actor_id', ?, 'action', 'renumbered', 'from_version', ?)) WHERE rowid = ?`,
      );
      // Every new number is past the question's highest, so no move lands on a number a row holds.
      for (const m of moves) setVersion.run(m.to_version, at, actor, m.from_version, m.rid);
      const events = [
        ...moves.map((m) => ({ ...m, reason: `Two saves wrote version ${m.from_version} of this answer. The older one keeps it; this one is now version ${m.to_version}.` })),
        ...migrated.map((m) => ({ ...m, kept_response_item_id: null, reason: `The versions migration moved this answer from version ${m.from_version} to ${m.to_version}, because another row held version ${m.from_version}.` })),
      ];
      for (const e of events) {
        recordEvent(db, {
          correlation_id: `review-${e.response_item_id}`,
          rfp_id: e.rfp_id,
          event_type: "response_item.renumbered",
          actor_type: flag("actor") ? "user" : "system",
          actor_id: actor,
          previous_state: `version ${e.from_version}`,
          new_state: `version ${e.to_version}`,
          reason: e.reason,
          related_object_type: "response_item",
          related_object_id: e.response_item_id,
          metadata: { requirement_id: e.requirement_id, from_version: e.from_version, version: e.to_version, kept_response_item_id: e.kept_response_item_id },
        });
      }
    })();
  }

  console.log(out.join("\n"));
  const total = moves.length + migrated.length;
  if (!total) console.log("Nothing to do.");
  else if (apply) console.log(`Done: ${moves.length} moved, ${moves.length + migrated.length} events recorded.`);
  else console.log(`Run again with --apply to ${moves.length ? `move ${moves.length} and ` : ""}record ${total} ${total === 1 ? "event" : "events"}.`);
}

main();
