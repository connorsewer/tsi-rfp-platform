import type BetterSqlite3 from "better-sqlite3";
import { recordEvent } from "@/lib/domain/events";
import type { Db } from "@/lib/domain/db";

/**
 * D-281. Words read from a PDF before D-260 (#727) can carry Calibri's "ti", "tf" and "tt"
 * ligatures as the lookalike letters "Microsoft: Print To PDF" maps them to ("documentaƟon",
 * "plaƞorms", "seƩlement"). New reads are cleaned by `unligature` in
 * ingest/passages/pdf-runs-worker.mjs; this cleans the rows already stored, the same way, so
 * search, library coverage, Ask and drafting read the real words (scripts/fix-ligatures.ts).
 *
 * What it changes, and nothing else:
 * - requirements: requirement_text, normalized_requirement.
 * - document_passages: text, with char_count and body_start moved by the letters added; the
 *   file's document_reads counts move by the same amount, so a complete read stays complete.
 *   Passage ids stay, so every row keeps its passages.
 * - document_chunks: text, with char_count (its length) moved by the letters added. Ask's file
 *   reads, extraction and the field check read these page texts.
 * - extracted_fields: extracted_value, normalized_value (the AI's copy of the RFP's words). A
 *   person's human_value is theirs and is never touched.
 * Answers, library entries and the record are left alone; their counts are reported.
 */

/** As pdf-runs-worker's `unligature`, character for character (a test holds them together). */
const LIGATURE_LOOKALIKES: Record<string, string> = { "Ɵ": "ti", "ƞ": "tf", "Ʃ": "tt" };
const LOOKALIKE = /(?<=\p{L})[ƟƞƩ]|[ƟƞƩ](?=\p{Ll})/gu;

export const unligature = (s: string) => s.replace(LOOKALIKE, (c) => LIGATURE_LOOKALIKES[c]);
export const LOOKALIKE_SOURCE = LOOKALIKE.source;

/** How many lookalikes `s` holds before `end` (each adds one character when cleaned). */
export function lookalikesBefore(s: string, end = s.length): number {
  let n = 0;
  for (const m of s.matchAll(LOOKALIKE)) if (m.index! < end) n++;
  return n;
}

/** The words a fix changes, before and after ("documentaƟon" → "documentation"), for the report. */
export function changedWords(s: string): string[] {
  return [...new Set(s.match(/[\p{L}\p{N}]*[ƟƞƩ][\p{L}\p{N}]*/gu) ?? [])].filter((w) => unligature(w) !== w);
}

export interface RequirementFix {
  requirement_id: string;
  rfp_id: string;
  requirement_text: string;
  normalized_requirement: string;
  words: string[];
}

export interface PassageFix {
  passage_id: string;
  rfp_id: string;
  package_item_id: string;
  text: string;
  body_start: number;
  /** Letters added: char_count and the read's counts move by this. */
  added: number;
  words: string[];
}

export interface ChunkFix {
  chunk_id: string;
  rfp_id: string;
  text: string;
  added: number;
  words: string[];
}

export interface FieldFix {
  extracted_field_id: string;
  rfp_id: string;
  field_name: string;
  extracted_value: string | null;
  normalized_value: string | null;
  words: string[];
}

export interface LigaturePlan {
  requirements: RequirementFix[];
  passages: PassageFix[];
  chunks: ChunkFix[];
  fields: FieldFix[];
  /** Left alone, counted so the report says what else holds them. */
  untouched: { answers: number; library: number };
}

/** For SQL: rows holding any of the three, so only those are read. */
const like = (col: string) => `(instr(${col}, 'Ɵ') > 0 OR instr(${col}, 'ƞ') > 0 OR instr(${col}, 'Ʃ') > 0)`;
const fixed = (s: string | null) => (s == null ? s : unligature(s));
const has = (s: string | null) => s != null && unligature(s) !== s;

/** Reads every stored row that a fix would change. Writes nothing. */
export function planLigatureFix(sqlite: BetterSqlite3.Database): LigaturePlan {
  const reqRows = sqlite
    .prepare(`SELECT requirement_id, rfp_id, requirement_text, normalized_requirement FROM requirements WHERE ${like("requirement_text")} OR ${like("normalized_requirement")} ORDER BY rfp_id, ordinal`)
    .all() as Array<{ requirement_id: string; rfp_id: string; requirement_text: string; normalized_requirement: string }>;
  const requirements = reqRows
    .filter((r) => has(r.requirement_text) || has(r.normalized_requirement))
    .map((r) => ({
      requirement_id: r.requirement_id,
      rfp_id: r.rfp_id,
      requirement_text: unligature(r.requirement_text),
      normalized_requirement: unligature(r.normalized_requirement),
      words: changedWords(`${r.requirement_text} ${r.normalized_requirement}`),
    }));

  const passRows = sqlite
    .prepare(`SELECT passage_id, rfp_id, package_item_id, text, body_start FROM document_passages WHERE ${like("text")} ORDER BY rfp_id, package_item_id, ordinal`)
    .all() as Array<{ passage_id: string; rfp_id: string; package_item_id: string; text: string; body_start: number }>;
  const passages = passRows
    .filter((p) => has(p.text))
    .map((p) => ({
      passage_id: p.passage_id,
      rfp_id: p.rfp_id,
      package_item_id: p.package_item_id,
      text: unligature(p.text),
      body_start: p.body_start + lookalikesBefore(p.text, p.body_start),
      added: lookalikesBefore(p.text),
      words: changedWords(p.text),
    }));

  const chunkRows = sqlite
    .prepare(`SELECT chunk_id, rfp_id, text FROM document_chunks WHERE ${like("text")} ORDER BY rfp_id, package_item_id, ordinal`)
    .all() as Array<{ chunk_id: string; rfp_id: string; text: string }>;
  const chunks = chunkRows
    .filter((c) => has(c.text))
    .map((c) => ({ chunk_id: c.chunk_id, rfp_id: c.rfp_id, text: unligature(c.text), added: lookalikesBefore(c.text), words: changedWords(c.text) }));

  const fieldRows = sqlite
    .prepare(`SELECT extracted_field_id, rfp_id, field_name, extracted_value, normalized_value FROM extracted_fields WHERE ${like("extracted_value")} OR ${like("normalized_value")} ORDER BY rfp_id, field_name`)
    .all() as Array<{ extracted_field_id: string; rfp_id: string; field_name: string; extracted_value: string | null; normalized_value: string | null }>;
  const fields = fieldRows
    .filter((f) => has(f.extracted_value) || has(f.normalized_value))
    .map((f) => ({
      extracted_field_id: f.extracted_field_id,
      rfp_id: f.rfp_id,
      field_name: f.field_name,
      extracted_value: fixed(f.extracted_value),
      normalized_value: fixed(f.normalized_value),
      words: changedWords(`${f.extracted_value ?? ""} ${f.normalized_value ?? ""}`),
    }));

  const count = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n;
  return {
    requirements,
    passages,
    chunks,
    fields,
    untouched: {
      answers: count(`SELECT COUNT(*) AS n FROM response_items WHERE ${like("response_text")}`),
      library: count(`SELECT COUNT(*) AS n FROM content_items WHERE ${like("content_text_or_reference")}`),
    },
  };
}

export const planSize = (p: LigaturePlan) => p.requirements.length + p.passages.length + p.chunks.length + p.fields.length;

/** Every RFP the plan touches, with what it changes there. */
export function byRfp(p: LigaturePlan): Map<string, { requirements: number; passages: number; chunks: number; fields: number; words: Set<string> }> {
  const out = new Map<string, { requirements: number; passages: number; chunks: number; fields: number; words: Set<string> }>();
  const at = (id: string) => out.get(id) ?? out.set(id, { requirements: 0, passages: 0, chunks: 0, fields: 0, words: new Set() }).get(id)!;
  const add = (rfp_id: string, kind: "requirements" | "passages" | "chunks" | "fields", words: string[]) => {
    const n = at(rfp_id);
    n[kind]++;
    for (const w of words) n.words.add(w);
  };
  for (const r of p.requirements) add(r.rfp_id, "requirements", r.words);
  for (const x of p.passages) add(x.rfp_id, "passages", x.words);
  for (const c of p.chunks) add(c.rfp_id, "chunks", c.words);
  for (const f of p.fields) add(f.rfp_id, "fields", f.words);
  return out;
}

export const LIGATURES_FIXED = "requirements.ligatures_fixed";

/**
 * Writes the plan in one transaction, with one `requirements.ligatures_fixed` event per RFP. Each
 * row is written only if it still holds the words the plan read, so a person's edit since then wins
 * and the row is counted as skipped. Running it again finds nothing to do.
 */
export function applyLigatureFix(db: Db, sqlite: BetterSqlite3.Database, plan: LigaturePlan, actor: { actor_type: "system" | "user"; actor_id: string }): { written: number; skipped: number } {
  let skipped = 0;
  const done: LigaturePlan = { requirements: [], passages: [], chunks: [], fields: [], untouched: plan.untouched };
  sqlite.transaction(() => {
    const req = sqlite.prepare(
      `UPDATE requirements SET requirement_text = @requirement_text, normalized_requirement = @normalized_requirement
       WHERE requirement_id = @requirement_id AND (${like("requirement_text")} OR ${like("normalized_requirement")})`,
    );
    const getReq = sqlite.prepare(`SELECT requirement_text, normalized_requirement FROM requirements WHERE requirement_id = ?`);
    for (const r of plan.requirements) {
      const now = getReq.get(r.requirement_id) as { requirement_text: string; normalized_requirement: string } | undefined;
      if (!now || unligature(now.requirement_text) !== r.requirement_text || unligature(now.normalized_requirement) !== r.normalized_requirement) {
        skipped++;
        continue;
      }
      if (req.run(r).changes) done.requirements.push(r);
    }

    const getPass = sqlite.prepare(`SELECT text FROM document_passages WHERE passage_id = ?`);
    const pass = sqlite.prepare(`UPDATE document_passages SET text = @text, body_start = @body_start, char_count = char_count + @added WHERE passage_id = @passage_id`);
    const read = sqlite.prepare(`UPDATE document_reads SET passage_chars = passage_chars + @added, source_chars = source_chars + @added WHERE package_item_id = @package_item_id`);
    for (const x of plan.passages) {
      const now = getPass.get(x.passage_id) as { text: string } | undefined;
      if (!now || unligature(now.text) !== x.text || now.text === x.text) {
        skipped++;
        continue;
      }
      if (pass.run(x).changes) {
        done.passages.push(x);
        read.run(x);
      }
    }

    const getChunk = sqlite.prepare(`SELECT text FROM document_chunks WHERE chunk_id = ?`);
    const chunk = sqlite.prepare(`UPDATE document_chunks SET text = @text, char_count = char_count + @added WHERE chunk_id = @chunk_id`);
    for (const c of plan.chunks) {
      const now = getChunk.get(c.chunk_id) as { text: string } | undefined;
      if (!now || unligature(now.text) !== c.text || now.text === c.text) {
        skipped++;
        continue;
      }
      if (chunk.run(c).changes) done.chunks.push(c);
    }

    const getField = sqlite.prepare(`SELECT extracted_value, normalized_value FROM extracted_fields WHERE extracted_field_id = ?`);
    const field = sqlite.prepare(`UPDATE extracted_fields SET extracted_value = @extracted_value, normalized_value = @normalized_value WHERE extracted_field_id = @extracted_field_id`);
    for (const f of plan.fields) {
      const now = getField.get(f.extracted_field_id) as { extracted_value: string | null; normalized_value: string | null } | undefined;
      if (!now || fixed(now.extracted_value) !== f.extracted_value || fixed(now.normalized_value) !== f.normalized_value || (!has(now.extracted_value) && !has(now.normalized_value))) {
        skipped++;
        continue;
      }
      if (field.run(f).changes) done.fields.push(f);
    }

    for (const [rfp_id, n] of byRfp(done)) {
      recordEvent(db, {
        correlation_id: `ligatures-${rfp_id}`,
        rfp_id,
        event_type: LIGATURES_FIXED,
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        reason: "The RFP's words were read before D-260 and held Calibri's ligatures as lookalike letters; they now read as the file prints them.",
        related_object_type: "rfp",
        related_object_id: rfp_id,
        metadata: { requirements: n.requirements, passages: n.passages, chunks: n.chunks, fields: n.fields, words: [...n.words].slice(0, 40) },
      });
    }
  })();
  return { written: planSize(done), skipped };
}
