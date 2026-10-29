import type BetterSqlite3 from "better-sqlite3";
import { recordEvent } from "@/lib/domain/events";
import type { Db } from "@/lib/domain/db";
import { applyFills, planFills, type FillPlan } from "./lost-letters";

/**
 * D-310. Words read before the reader filled lost ligatures (`lost-letters.ts`) still hold U+FFFD
 * ("informa�on"). This fills the rows already stored, the same way, so Requirements, search, library
 * coverage, Ask and drafting read the real words (scripts/fill-lost-letters.ts). It touches what D-281's
 * fix touches, the same way:
 * - requirements: requirement_text, normalized_requirement.
 * - document_passages: text, with char_count and body_start moved by the letters added; the file's
 *   document_reads counts move by the same amount, so a complete read stays complete. Passage ids stay.
 * - document_chunks: text, with char_count (its length) moved by the letters added.
 * - extracted_fields: extracted_value, normalized_value. A person's human_value is never touched.
 * Answers, library entries and the record are left alone; their counts are reported. Each RFP's words are
 * read together, so the fills its sure words use settle a word two fills would fit. A word with no sure
 * fill keeps its gap. In an RFP that shows gaps, a word printed with one "t" for "tt" ("writen") is mended too.
 */

export interface RowFix {
  table: "requirements" | "document_passages" | "document_chunks" | "extracted_fields";
  id: string;
  rfp_id: string;
  /** Column → [as stored, as filled]. Only columns that change. */
  columns: Record<string, [string, string]>;
  /** Every column the plan read, as stored: the row is written only if all still match. */
  read: Record<string, string | null>;
  /** document_passages: the new body_start. */
  body_start?: number;
  /** document_passages: the file, whose read's counts move by `added`. */
  package_item_id?: string;
  /** Letters added to `text` (passages and page texts). */
  added: number;
}

export interface RfpFill {
  rfp_id: string;
  rows: RowFix[];
  /** Each word filled, once, with how often: "informa�on" → "information". */
  filled: Map<string, { to: string; n: number }>;
  /** Words left with their gaps, with how often. */
  unsure: Map<string, number>;
}

export interface LostLettersPlan {
  rfps: RfpFill[];
  untouched: { answers: number; library: number };
}

const LOST_SQL = (col: string) => `instr(${col}, char(65533)) > 0`;

interface Read {
  table: RowFix["table"];
  id: string;
  rfp_id: string;
  values: Record<string, string | null>;
  body_start?: number;
  package_item_id?: string;
}

/** Every row of every RFP that holds a gap anywhere: the whole RFP, since its words without a gap can show the "tt" mend. */
function readAll(sqlite: BetterSqlite3.Database): Read[] {
  const rfps = `SELECT rfp_id FROM requirements WHERE ${LOST_SQL("requirement_text")} OR ${LOST_SQL("normalized_requirement")}
    UNION SELECT rfp_id FROM document_passages WHERE ${LOST_SQL("text")}
    UNION SELECT rfp_id FROM document_chunks WHERE ${LOST_SQL("text")}
    UNION SELECT rfp_id FROM extracted_fields WHERE ${LOST_SQL("extracted_value")} OR ${LOST_SQL("normalized_value")}`;
  const out: Read[] = [];
  for (const r of sqlite
    .prepare(`SELECT requirement_id, rfp_id, requirement_text, normalized_requirement FROM requirements WHERE rfp_id IN (${rfps}) ORDER BY rfp_id, ordinal`)
    .all() as Array<{ requirement_id: string; rfp_id: string; requirement_text: string; normalized_requirement: string }>)
    out.push({ table: "requirements", id: r.requirement_id, rfp_id: r.rfp_id, values: { requirement_text: r.requirement_text, normalized_requirement: r.normalized_requirement } });
  for (const p of sqlite
    .prepare(`SELECT passage_id, rfp_id, package_item_id, text, body_start FROM document_passages WHERE rfp_id IN (${rfps}) ORDER BY rfp_id, package_item_id, ordinal`)
    .all() as Array<{ passage_id: string; rfp_id: string; package_item_id: string; text: string; body_start: number }>)
    out.push({ table: "document_passages", id: p.passage_id, rfp_id: p.rfp_id, values: { text: p.text }, body_start: p.body_start, package_item_id: p.package_item_id });
  for (const c of sqlite
    .prepare(`SELECT chunk_id, rfp_id, text FROM document_chunks WHERE rfp_id IN (${rfps}) ORDER BY rfp_id, package_item_id, ordinal`)
    .all() as Array<{ chunk_id: string; rfp_id: string; text: string }>)
    out.push({ table: "document_chunks", id: c.chunk_id, rfp_id: c.rfp_id, values: { text: c.text } });
  for (const f of sqlite
    .prepare(`SELECT extracted_field_id, rfp_id, extracted_value, normalized_value FROM extracted_fields WHERE rfp_id IN (${rfps}) ORDER BY rfp_id, field_name`)
    .all() as Array<{ extracted_field_id: string; rfp_id: string; extracted_value: string | null; normalized_value: string | null }>)
    out.push({ table: "extracted_fields", id: f.extracted_field_id, rfp_id: f.rfp_id, values: { extracted_value: f.extracted_value, normalized_value: f.normalized_value } });
  return out;
}

function fixRow(r: Read, plan: FillPlan, into: RfpFill): RowFix | null {
  const columns: Record<string, [string, string]> = {};
  let added = 0;
  let body_start = r.body_start;
  for (const [col, value] of Object.entries(r.values)) {
    if (value == null) continue;
    const f = applyFills(value, plan);
    for (const w of f.filled) {
      const at = into.filled.get(w.from);
      if (at) at.n++;
      else into.filled.set(w.from, { to: w.to!, n: 1 });
    }
    for (const u of f.unsure) into.unsure.set(u, (into.unsure.get(u) ?? 0) + 1);
    if (f.text === value) continue;
    columns[col] = [value, f.text];
    if (col === "text") {
      added = f.added;
      if (body_start != null) body_start += f.addedBefore(body_start);
    }
  }
  if (!Object.keys(columns).length) return null;
  return { table: r.table, id: r.id, rfp_id: r.rfp_id, columns, read: r.values, added, ...(r.table === "document_passages" ? { body_start, package_item_id: r.package_item_id } : {}) };
}

/** Reads every stored row holding a lost letter and decides each one's fill. Writes nothing. */
export function planLostLetters(sqlite: BetterSqlite3.Database): LostLettersPlan {
  const byRfp = new Map<string, Read[]>();
  for (const r of readAll(sqlite)) byRfp.set(r.rfp_id, [...(byRfp.get(r.rfp_id) ?? []), r]);
  const rfps: RfpFill[] = [];
  for (const [rfp_id, reads] of byRfp) {
    const plan = planFills(reads.flatMap((r) => Object.values(r.values)));
    const out: RfpFill = { rfp_id, rows: [], filled: new Map(), unsure: new Map() };
    for (const r of reads) {
      const fix = fixRow(r, plan, out);
      if (fix) out.rows.push(fix);
    }
    rfps.push(out);
  }
  const count = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n;
  return {
    rfps,
    untouched: {
      answers: count(`SELECT COUNT(*) AS n FROM response_items WHERE ${LOST_SQL("response_text")}`),
      library: count(`SELECT COUNT(*) AS n FROM content_items WHERE ${LOST_SQL("content_text_or_reference")}`),
    },
  };
}

export const planRows = (p: LostLettersPlan) => p.rfps.reduce((n, r) => n + r.rows.length, 0);

/** Rows per table, for the report. */
export function tableCounts(rows: RowFix[]): Record<RowFix["table"], number> {
  const out = { requirements: 0, document_passages: 0, document_chunks: 0, extracted_fields: 0 };
  for (const r of rows) out[r.table]++;
  return out;
}

export const LOST_LETTERS_FILLED = "requirements.lost_letters_filled";

const KEY: Record<RowFix["table"], string> = {
  requirements: "requirement_id",
  document_passages: "passage_id",
  document_chunks: "chunk_id",
  extracted_fields: "extracted_field_id",
};

/**
 * Writes the plan in one transaction, with one `requirements.lost_letters_filled` event per RFP. Each row is
 * written only if every column the plan read still holds it, so a person's edit since then wins and the
 * row is counted as skipped. Running it again finds nothing to write: only the words it left unsure.
 */
export function applyLostLetters(db: Db, sqlite: BetterSqlite3.Database, plan: LostLettersPlan, actor: { actor_type: "system" | "user"; actor_id: string }): { written: number; skipped: number } {
  let written = 0;
  let skipped = 0;
  sqlite.transaction(() => {
    const read = sqlite.prepare(`UPDATE document_reads SET passage_chars = passage_chars + @added, source_chars = source_chars + @added WHERE package_item_id = @package_item_id`);
    for (const rfp of plan.rfps) {
      const done: RowFix[] = [];
      for (const row of rfp.rows) {
        const cols = Object.keys(row.columns);
        const readCols = Object.keys(row.read);
        const now = sqlite.prepare(`SELECT ${readCols.join(", ")} FROM ${row.table} WHERE ${KEY[row.table]} = ?`).get(row.id) as Record<string, string | null> | undefined;
        if (!now || readCols.some((c) => now[c] !== row.read[c])) {
          skipped++;
          continue;
        }
        const sets = cols.map((c) => `${c} = @${c}`);
        const params: Record<string, string | number> = { id: row.id, ...Object.fromEntries(cols.map((c) => [c, row.columns[c][1]])) };
        if (row.table === "document_passages") {
          sets.push("body_start = @body_start", "char_count = char_count + @added");
          Object.assign(params, { body_start: row.body_start!, added: row.added });
        } else if (row.table === "document_chunks") {
          sets.push("char_count = char_count + @added");
          params.added = row.added;
        }
        sqlite.prepare(`UPDATE ${row.table} SET ${sets.join(", ")} WHERE ${KEY[row.table]} = @id`).run(params);
        if (row.table === "document_passages" && row.added) read.run({ added: row.added, package_item_id: row.package_item_id });
        done.push(row);
      }
      if (!done.length) continue;
      written += done.length;
      const n = tableCounts(done);
      recordEvent(db, {
        correlation_id: `lost-letters-${rfp.rfp_id}`,
        rfp_id: rfp.rfp_id,
        event_type: LOST_LETTERS_FILLED,
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        reason: "The RFP's file drew some letter pairs with no text behind them, so its words were stored with gaps; each gap that can only be one word now holds its letters.",
        related_object_type: "rfp",
        related_object_id: rfp.rfp_id,
        metadata: {
          requirements: n.requirements,
          passages: n.document_passages,
          chunks: n.document_chunks,
          fields: n.extracted_fields,
          words: [...rfp.filled.values()].map((w) => w.to).slice(0, 40),
          left_unsure: rfp.unsure.size,
        },
      });
    }
  })();
  return { written, skipped };
}
