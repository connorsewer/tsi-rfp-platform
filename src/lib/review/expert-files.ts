import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, gte, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, UntrustedText } from "@/lib/ai-gateway/contracts";
import { expert_file_reads, sme_questions } from "@/lib/domain/schema";
import type { EXPERT_FILE_FAILURE, EXPERT_FILE_VIA } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { expertFileReaderTask } from "@/lib/ai-gateway/tasks/expert-file-reader";
import { checkZip, ROUND_TRIP_LIMITS, XLSX_LIMITS, ZipTooLargeError } from "@/lib/ingest/zip-guard";
import { extractPdfText } from "@/lib/ingest/text/pdf";
import { extractDocxText } from "@/lib/ingest/text/docx";
import { extractXlsxText } from "@/lib/ingest/text/xlsx";
import { extractPlainText } from "@/lib/ingest/text/plain";
import type { ExtractedChunk } from "@/lib/ingest/text/types";
import { lineWhere } from "./file-reply";

/**
 * D-337. An expert sends a file instead of an answer (a policy, a scorecard). Signet reads it against
 * that expert's open questions on one RFP and says, per question, whether the file answers it, with
 * the file's own lines. The reading is Signet's: it is stored here, shown as Signet's, and never
 * records an answer. Only a send does (the expert on their link, or a writer's record card), and what
 * a send records is the file's own lines and what the person typed, never Signet's words.
 */

export type ExpertFileRow = typeof expert_file_reads.$inferSelect;
export type ExpertFileResult = NonNullable<ExpertFileRow["results"]>[number];
export type ExpertFileFailure = (typeof EXPERT_FILE_FAILURE)[number];

export const EXPERT_FILE_MAX_MB = 15;
export const EXPERT_FILE_MAX_BYTES = EXPERT_FILE_MAX_MB * 1024 * 1024;
/** D-337b1: files one reply may carry, read or kept. */
export const EXPERT_FILES_PER_REPLY = 5;
/** Files one expert link may have read in a day; each reading is a model call charged to the person who asked. */
export const EXPERT_FILE_DAILY = 10;
/** What a reading may hand the model of a file, in characters. A longer file is read from its start. */
const MAX_FILE_CHARS = 80_000;
const PASSAGE_CHARS = 1_500;
const READ_TIMEOUT_MS = 90_000;

/** The only files read, by extension, each with the bytes it must start with. Anything else is refused. */
export const EXPERT_FILE_TYPES = {
  ".pdf": { mime: "application/pdf", magic: "%PDF" },
  ".docx": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: "PK\u0003\u0004" },
  ".xlsx": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magic: "PK\u0003\u0004" },
  ".txt": { mime: "text/plain", magic: null },
} as const;
type FileExt = keyof typeof EXPERT_FILE_TYPES;
const isExt = (e: string): e is FileExt => e in EXPERT_FILE_TYPES;

export type AddRefusal = { ok: false; code: "too_large" | "wrong_type" | "daily_limit" | "bad_file" | "empty"; message: string };

/** Each refusal as a sentence with the next act (D-337). `writer` names who else can take the file. */
export function refusalWords(code: AddRefusal["code"] | ExpertFileFailure, writer: string): string {
  switch (code) {
    case "too_large":
      return `This file is over ${EXPERT_FILE_MAX_MB} MB. Send a smaller file, or write your reply.`;
    case "wrong_type":
      return "Signet reads PDF, Word, Excel and text files. Save the file as one of these, or write your reply.";
    case "daily_limit":
      return `This link cannot read more files today. Write your reply, or send the file to ${writer}.`;
    case "bad_file":
    case "empty":
      return "Signet cannot open this file. Send it again, or write your reply.";
    case "no_text":
      return `Signet cannot read the words in this file. It may be a scanned picture. Write your reply, or send the file to ${writer}.`;
    case "timed_out":
      return "Signet took too long to read this file. You can still send it, or write your reply.";
    case "model_failed":
      return "Signet could not read this file just now. You can still send it, or write your reply.";
  }
}

/** The day's readings on one link (or by one writer), from midnight UTC. */
function readsToday(db: Db, uploaded_by: string, now: Date): number {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  return db
    .select({ id: expert_file_reads.expert_file_read_id })
    .from(expert_file_reads)
    .where(and(eq(expert_file_reads.uploaded_by, uploaded_by), gte(expert_file_reads.uploaded_at, day)))
    .all().length;
}

/** D-337b2: what a card can check before the bytes are read: a type Signet reads, by name, and the size. */
export function fileKindProblem(file_name: string, size_bytes: number): "too_large" | "wrong_type" | "empty" | null {
  if (!size_bytes) return "empty";
  if (size_bytes > EXPERT_FILE_MAX_BYTES) return "too_large";
  return isExt(path.extname(file_name).toLowerCase()) ? null : "wrong_type";
}

/** Checks the bytes are the type the name says, before anything is kept. Null when they are. */
export function fileProblem(file_name: string, buffer: Buffer): AddRefusal["code"] | null {
  if (!buffer.length) return "empty";
  if (buffer.length > EXPERT_FILE_MAX_BYTES) return "too_large";
  const ext = path.extname(file_name).toLowerCase();
  if (!isExt(ext)) return "wrong_type";
  const { magic } = EXPERT_FILE_TYPES[ext];
  if (magic && buffer.subarray(0, magic.length).toString("latin1") !== magic) return "wrong_type";
  if (ext === ".txt" && buffer.includes(0)) return "wrong_type";
  if (ext === ".docx" || ext === ".xlsx") {
    // The tighter Word limits: this file comes from outside TSI, on a public link.
    try {
      if (!checkZip(buffer, ext === ".docx" ? ROUND_TRIP_LIMITS : XLSX_LIMITS).size) return "bad_file";
    } catch (e) {
      return e instanceof ZipTooLargeError ? "too_large" : "bad_file";
    }
  }
  return null;
}

/**
 * Keeps an expert's file for reading. The name the sender gave is kept for display only; the file is
 * stored under a generated name in the RFP's uploads folder (so backups and an RFP's delete take it).
 */
export function addExpertFile(
  db: Db,
  input: {
    rfp_id: string;
    sme_person_id: string | null;
    file_name: string;
    buffer: Buffer;
    via: (typeof EXPERT_FILE_VIA)[number];
    uploaded_by: string;
    /** D-337b1: a supporting file sent with a gate verdict, kept and never read. */
    keep?: boolean;
    writer?: string;
    now?: Date;
    root?: string;
  },
): { ok: true; row: ExpertFileRow } | AddRefusal {
  const now = input.now ?? new Date();
  const writer = input.writer ?? "the person who asked you";
  const problem = fileProblem(input.file_name, input.buffer);
  if (problem) return { ok: false, code: problem, message: refusalWords(problem, writer) };
  if (input.via === "expert_link" && readsToday(db, input.uploaded_by, now) >= EXPERT_FILE_DAILY) return { ok: false, code: "daily_limit", message: refusalWords("daily_limit", writer) };

  const ext = path.extname(input.file_name).toLowerCase() as FileExt;
  const id = randomUUID();
  const rel = path.join("data", "uploads", input.rfp_id, "expert-files", `${id}${ext}`);
  const abs = path.join(input.root ?? process.cwd(), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, input.buffer);
  const shown = path.basename(input.file_name).replace(/[\u0000-\u001f]/g, "").slice(-160) || `file${ext}`;

  return db.transaction((tx) => {
    const row = tx
      .insert(expert_file_reads)
      .values({
        expert_file_read_id: id,
        rfp_id: input.rfp_id,
        sme_person_id: input.sme_person_id,
        file_name: shown,
        file_path: rel,
        checksum: createHash("sha256").update(input.buffer).digest("hex"),
        mime_type: EXPERT_FILE_TYPES[ext].mime,
        uploaded_via: input.via,
        uploaded_by: input.uploaded_by,
        uploaded_at: now.toISOString(),
        status: input.keep ? "kept" : "reading",
      })
      .returning()
      .get();
    recordEvent(tx, {
      correlation_id: `expert-file-${id}`,
      rfp_id: input.rfp_id,
      event_type: "sme_question.file_added",
      actor_type: "user",
      actor_id: input.uploaded_by,
      related_object_type: "expert_file_read",
      related_object_id: id,
      new_state: row.status,
      metadata: { uploaded_via: input.via, bytes: input.buffer.length, type: ext.slice(1), sme_person_id: input.sme_person_id },
    });
    return { ok: true as const, row };
  });
}

/**
 * The questions a file is read against: those named, in that order, when they are the expert's on
 * this RFP (open or not, since a send may beat the reading); else the expert's open ones, soonest due first.
 */
export function openQuestionsFor(db: Db, rfp_id: string, person_id: string | null, only?: readonly string[]) {
  if (!person_id) return [];
  const mine = and(eq(sme_questions.rfp_id, rfp_id), eq(sme_questions.sme_person_id, person_id));
  if (only) {
    const rows = only.length ? db.select().from(sme_questions).where(and(mine, inArray(sme_questions.sme_question_id, [...only]))).all() : [];
    return only.flatMap((id) => rows.filter((r) => r.sme_question_id === id));
  }
  return db
    .select()
    .from(sme_questions)
    .where(and(mine, inArray(sme_questions.status, ["awaiting_response", "overdue", "approved_for_dispatch"])))
    .all()
    .sort((a, b) => (a.due_at ?? "9").localeCompare(b.due_at ?? "9"));
}

async function chunksOf(file: string, mime: string | null): Promise<ExtractedChunk[]> {
  if (mime === EXPERT_FILE_TYPES[".pdf"].mime) return (await extractPdfText(file)).chunks;
  if (mime === EXPERT_FILE_TYPES[".docx"].mime) return (await extractDocxText(file)).chunks;
  if (mime === EXPERT_FILE_TYPES[".xlsx"].mime) return (await extractXlsxText(file)).chunks;
  return (await extractPlainText(file)).chunks;
}

/** The file as passages of about 1,500 characters, each with the page it starts on when the file has pages. */
export function filePassages(chunks: readonly ExtractedChunk[]): Array<{ id: string; text: string; page: number | null }> {
  const out: Array<{ id: string; text: string; page: number | null }> = [];
  let total = 0;
  for (const c of chunks) {
    const text = c.text.trim();
    if (!text || total >= MAX_FILE_CHARS) continue;
    const page = c.locator_type === "page" ? Number(c.locator_value.replace(/\D+/g, "")) || null : null;
    const last = out.at(-1);
    if (last && last.page === page && last.text.length + text.length + 1 <= PASSAGE_CHARS) last.text = `${last.text}\n${text}`;
    else out.push({ id: `f${out.length + 1}`, text, page });
    total += text.length;
  }
  return out;
}

/** Whitespace, curly quotes and dashes as one, so a quote copied from the file still matches it. */
export const normWords = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * The model's reading, held to the file: a quote stays only when its words are in the passage it
 * names, and a question counts as answered only with at least one quote that stayed.
 */
export function heldToFile(
  out: { questions: Array<{ sme_question_id: string; answered: boolean; answer: string | null; quotes: Array<{ passage_id: string; text: string }> }> },
  passages: ReadonlyArray<{ id: string; text: string; page: number | null }>,
  question_ids: readonly string[],
): ExpertFileResult[] {
  const byId = new Map(passages.map((p) => [p.id, p]));
  return question_ids.map((qid) => {
    const said = out.questions.find((q) => q.sme_question_id === qid);
    const quotes = (said?.answered ? said.quotes : [])
      .filter((q) => {
        const p = byId.get(q.passage_id);
        return p && normWords(q.text).length >= 3 && normWords(p.text).includes(normWords(q.text));
      })
      .map((q) => ({ text: q.text.trim(), page: byId.get(q.passage_id)?.page ?? null }));
    const answered = Boolean(said?.answered && quotes.length && said.answer?.trim());
    return { sme_question_id: qid, answered, answer: answered ? said!.answer!.trim() : null, quotes: answered ? quotes : [] };
  });
}

function finish(db: Db, row: ExpertFileRow, set: Partial<ExpertFileRow>, metadata: Record<string, unknown>): ExpertFileRow {
  return db.transaction((tx) => {
    // Sent while Signet read: what the person typed stays beside each question when the reading lands.
    const now = set.results ? tx.select({ results: expert_file_reads.results }).from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, row.expert_file_read_id)).get() : undefined;
    const typed = new Map((now?.results ?? []).flatMap((r) => (r.typed !== undefined ? [[r.sme_question_id, r.typed] as const] : [])));
    if (set.results && typed.size) set = { ...set, results: set.results.map((r) => (typed.has(r.sme_question_id) ? { ...r, typed: typed.get(r.sme_question_id) } : r)) };
    // D-337b2: a file a writer removed while Signet read it stays removed, and the reading is dropped.
    const done = tx
      .update(expert_file_reads)
      .set(set)
      .where(and(eq(expert_file_reads.expert_file_read_id, row.expert_file_read_id), eq(expert_file_reads.status, "reading")))
      .returning()
      .get();
    if (!done) return tx.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, row.expert_file_read_id)).get()!;
    recordEvent(tx, {
      correlation_id: `expert-file-${row.expert_file_read_id}`,
      rfp_id: row.rfp_id,
      event_type: "sme_question.file_read",
      actor_type: "system",
      actor_id: "review.readExpertFile",
      related_object_type: "expert_file_read",
      related_object_id: row.expert_file_read_id,
      previous_state: "reading",
      new_state: done.status,
      metadata,
    });
    return done;
  });
}

/**
 * Reads a kept file against the questions named (the expert's open ones on the RFP when none are),
 * as one model call charged to whoever the work in progress is charged to. Writes the reading and one
 * `sme_question.file_read` event; records no answer.
 */
export async function readExpertFile(
  db: Db,
  gateway: AiGateway,
  input: { expert_file_read_id: string; sme_question_ids?: readonly string[]; correlation_id: string; root?: string; timeout_ms?: number },
): Promise<ExpertFileRow> {
  const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, input.expert_file_read_id)).get();
  if (!row) throw new Error(`readExpertFile: no file ${input.expert_file_read_id}`);
  if (row.status !== "reading") return row;
  const questions = openQuestionsFor(db, row.rfp_id, row.sme_person_id, input.sme_question_ids);
  if (!questions.length) return finish(db, row, { status: "read", results: [] }, { found: [], not_found: [] });

  let passages: ReturnType<typeof filePassages>;
  try {
    passages = filePassages(await chunksOf(path.join(input.root ?? process.cwd(), row.file_path), row.mime_type));
  } catch {
    return finish(db, row, { status: "failed", failure: "no_text" }, { failure: "no_text" });
  }
  if (!passages.length) return finish(db, row, { status: "failed", failure: "no_text" }, { failure: "no_text" });

  const fenced: UntrustedText[] = [
    ...questions.map((q) => ({ source_object_type: "expert_question", source_object_id: q.sme_question_id, text: `${q.subject}\n${q.body}` })),
    ...passages.map((p) => ({ source_object_type: "expert_file", source_object_id: p.id, text: p.text })),
  ];
  const question_ids = questions.map((q) => q.sme_question_id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => resolve("timed_out"), input.timeout_ms ?? READ_TIMEOUT_MS);
  });
  try {
    const run = await Promise.race([gateway.generate(expertFileReaderTask, { question_ids, passages: fenced }, { rfp_id: row.rfp_id, correlation_id: input.correlation_id }), timeout]);
    if (run === "timed_out") return finish(db, row, { status: "failed", failure: "timed_out" }, { failure: "timed_out" });
    if (run.output.status !== "ok" || !run.output.result) return finish(db, row, { status: "failed", failure: "model_failed", ai_run_id: run.ai_run_id }, { failure: "model_failed" });
    const results = heldToFile(run.output.result, passages, question_ids);
    return finish(
      db,
      row,
      { status: "read", results, ai_run_id: run.ai_run_id },
      { found: results.filter((r) => r.answered).map((r) => r.sme_question_id), not_found: results.filter((r) => !r.answered).map((r) => r.sme_question_id) },
    );
  } catch {
    return finish(db, row, { status: "failed", failure: "model_failed" }, { failure: "model_failed" });
  } finally {
    clearTimeout(timer);
  }
}

const nameList = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * What a send records for one question: the person's own line, then the lines Signet found for it
 * in each file (naming the file when there are several), then the files' names. Never Signet's
 * answer. Null when there is nothing to record for this question (no line typed, and every file
 * has nothing for it once read). A file still being read, failed or kept goes with the reply anyway.
 */
export function replyFromFiles(rows: ReadonlyArray<Pick<ExpertFileRow, "file_name" | "status" | "results">>, sme_question_id: string, typed: string): string | null {
  if (!rows.length) return null;
  const own = typed.trim();
  const many = rows.length > 1;
  const lines = rows.flatMap((row) => {
    const found = row.status === "read" ? row.results?.find((r) => r.sme_question_id === sme_question_id && r.answered) : undefined;
    return (found?.quotes ?? []).map((q) => `${lineWhere(q.page, many ? row.file_name : null)}: "${q.text}"`);
  });
  const unread = rows.some((r) => r.status !== "read");
  if (!own && !lines.length && !unread) return null;
  const names = rows.map((r) => r.file_name);
  return [own, ...lines, many ? `Sent the files ${nameList(names)}.` : `Sent the file ${names[0]}.`].filter(Boolean).join("\n\n");
}

/** One file's reply (D-337). */
export const replyFromFile = (row: Pick<ExpertFileRow, "file_name" | "status" | "results">, sme_question_id: string, typed: string) => replyFromFiles([row], sme_question_id, typed);

/**
 * Marks a file as sent: the expert sent it as their reply, or a writer recorded it. Sent before
 * Signet finished reading, the questions it went with are kept as unread rows, so the writer's
 * page still finds the file; a reading that finishes later puts its own rows in their place.
 */
export function markFileSent(db: Db, expert_file_read_id: string, sent_for: readonly string[], now: Date = new Date(), typed: Readonly<Record<string, string>> = {}) {
  const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, expert_file_read_id)).get();
  if (!row) return;
  const known = new Set((row.results ?? []).map((r) => r.sme_question_id));
  const sent = new Set(sent_for);
  // D-337b1: what the person typed is kept as typed beside each question it went with, so pages read it from here.
  const results = [...(row.results ?? []), ...sent_for.filter((id) => !known.has(id)).map((id) => ({ sme_question_id: id, answered: false, answer: null, quotes: [] }))].map((r) =>
    sent.has(r.sme_question_id) ? { ...r, typed: (typed[r.sme_question_id] ?? "").trim() } : r,
  );
  db.update(expert_file_reads).set({ sent_at: now.toISOString(), results }).where(eq(expert_file_reads.expert_file_read_id, expert_file_read_id)).run();
}

