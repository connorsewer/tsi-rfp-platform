import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { expert_file_reads, people, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { actorName } from "@/lib/shell/people";
import { firstName } from "@/lib/text/first-name";
import { asksAboutGate } from "./gate-verdicts";
import { readInBackground } from "./expert-file-link";
import { addExpertFile, EXPERT_FILES_PER_REPLY, markFileSent, refusalWords, type ExpertFileRow } from "./expert-files";

/**
 * D-337b2. A writer adds a file an expert sent by email. Signet reads it against that expert's open
 * questions on the RFP, charged to the writer, as it reads a file sent on the expert's link. The
 * reading is Signet's and records nothing: a writer records an answer with the same act as a pasted
 * reply (`sme_answer_record`), under their own name, and the files go with that one question.
 *
 * A writer's file is sent one question at a time. Which questions it went with is kept on the file's
 * own `results`: a question's entry carries `typed` once the file was recorded with it (D-337b1), so no
 * new table or column holds it. On a gate question the file is kept and never read (D-271).
 */

type Refused = { ok: false; message: string };

const OPEN = ["awaiting_response", "overdue", "approved_for_dispatch"] as const;
const isOpen = (s: string) => (OPEN as readonly string[]).includes(s);

export const WRITER_FILE_LIMIT = EXPERT_FILES_PER_REPLY;
export const WRITER_LIMIT_WORDS = `You can add up to ${WRITER_FILE_LIMIT} files. Remove a file to add another.`;
const NOT_HERE = "Add the file again. Signet cannot find it on this question.";

export interface WriterScope {
  rfp_id: string;
  person_id: string;
  question: typeof sme_questions.$inferSelect;
  /** A gate question: its files are kept and never read. */
  gate: boolean;
  /** The expert's open questions on the RFP a file is read against: not a gate's, and not one asked inside a document sent whole. */
  readFor: string[];
}

/** The expert's open questions on the RFP a reading answers, soonest due first. */
function readable(db: Db, rfp_id: string, person_id: string): string[] {
  return db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, rfp_id), eq(sme_questions.sme_person_id, person_id), inArray(sme_questions.status, [...OPEN])))
    .all()
    .filter((q) => !q.expert_document_id && !asksAboutGate(db, q))
    .sort((a, b) => (a.due_at ?? "9").localeCompare(b.due_at ?? "9"))
    .map((q) => q.sme_question_id);
}

/** An open question on the RFP, with an expert, not asked inside a document sent whole. */
export function writerScope(db: Db, rfp_id: string, sme_question_id: string): WriterScope | Refused {
  const q = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.sme_question_id, sme_question_id), eq(sme_questions.rfp_id, rfp_id)))
    .get();
  if (!q) return { ok: false, message: "That expert question is not on this RFP. Read Expert questions again for its id." };
  if (!q.sme_person_id) return { ok: false, message: "Choose an expert for this question first." };
  if (!isOpen(q.status) || q.expert_document_id) return { ok: false, message: "This question is not waiting for an answer, so it takes no file." };
  return { rfp_id, person_id: q.sme_person_id, question: q, gate: asksAboutGate(db, q), readFor: readable(db, rfp_id, q.sme_person_id) };
}

/** The questions a file was recorded with. A file sent before D-337b1 kept no typed words: then every question it was read for. */
export function sentWith(row: Pick<ExpertFileRow, "results" | "sent_at">): string[] {
  if (!row.sent_at) return [];
  const all = row.results ?? [];
  const typed = all.filter((r) => r.typed !== undefined);
  return (typed.length ? typed : all).map((r) => r.sme_question_id);
}

/** For a gate's file: the gate question it was added for. */
const keptFor = (row: ExpertFileRow) => (row.results ?? []).map((r) => r.sme_question_id);

/** The open questions a writer's file may still go with: read for, or kept for, and not yet recorded with. */
function stillFor(row: ExpertFileRow, readFor: readonly string[], open: ReadonlySet<string>): string[] {
  if (row.status === "removed") return [];
  const sent = new Set(sentWith(row));
  const ids = row.status === "kept" ? keptFor(row) : readFor;
  return ids.filter((id) => open.has(id) && !sent.has(id));
}

/** The writer files on one expert and RFP that still count: not removed, and not yet recorded with every open question they serve. */
function liveFiles(db: Db, scope: Pick<WriterScope, "rfp_id" | "person_id" | "readFor">): Array<{ row: ExpertFileRow; still: string[] }> {
  const open = new Set(
    db
      .select({ id: sme_questions.sme_question_id })
      .from(sme_questions)
      .where(and(eq(sme_questions.rfp_id, scope.rfp_id), eq(sme_questions.sme_person_id, scope.person_id), inArray(sme_questions.status, [...OPEN])))
      .all()
      .map((r) => r.id),
  );
  return db
    .select()
    .from(expert_file_reads)
    .where(and(eq(expert_file_reads.rfp_id, scope.rfp_id), eq(expert_file_reads.sme_person_id, scope.person_id), eq(expert_file_reads.uploaded_via, "writer")))
    .all()
    .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))
    .flatMap((row) => {
      const still = stillFor(row, scope.readFor, open);
      return still.length ? [{ row, still }] : [];
    });
}

/** Whether a writer may add a file on this question now: open, with an expert, and fewer than five files in play. */
export function canAddWriterFile(db: Db, rfp_id: string, sme_question_id: string): WriterScope | Refused {
  const scope = writerScope(db, rfp_id, sme_question_id);
  if ("ok" in scope) return scope;
  if (!scope.gate && !scope.readFor.length) return { ok: false, message: "This question is not waiting for an answer, so it takes no file." };
  if (liveFiles(db, scope).length >= WRITER_FILE_LIMIT) return { ok: false, message: WRITER_LIMIT_WORDS };
  return scope;
}

/**
 * A writer adds a file the expert sent. It is checked and kept as an expert's file is, and Signet
 * reads it against the expert's open questions, charged to the writer. On a gate question it is kept
 * for that question and never read. Five at a time per expert on an RFP.
 */
export function addWriterFile(
  db: Db,
  gateway: AiGateway,
  input: { rfp_id: string; sme_question_id: string; file_name: string; buffer: Buffer; actor_id: string; via?: "button" | "ask"; now?: Date; root?: string },
): { ok: true; row: ExpertFileRow; gate: boolean } | Refused {
  const scope = canAddWriterFile(db, input.rfp_id, input.sme_question_id);
  if ("ok" in scope) return scope;
  const added = addExpertFile(db, {
    rfp_id: scope.rfp_id,
    sme_person_id: scope.person_id,
    file_name: input.file_name,
    buffer: input.buffer,
    via: "writer",
    uploaded_by: input.actor_id,
    keep: scope.gate,
    writer: firstName(actorName(input.actor_id)),
    now: input.now,
    root: input.root,
  });
  if (!added.ok) return { ok: false, message: added.message.replace(", or write your reply", ", or paste what they said") };
  if (scope.gate) {
    // A gate's file belongs to that gate question: its one entry says so, and it is never read.
    const row = db
      .update(expert_file_reads)
      .set({ results: [{ sme_question_id: scope.question.sme_question_id, answered: false, answer: null, quotes: [] }] })
      .where(eq(expert_file_reads.expert_file_read_id, added.row.expert_file_read_id))
      .returning()
      .get();
    return { ok: true, row, gate: true };
  }
  readInBackground(db, gateway, added.row, { sme_question_ids: scope.readFor, spend_owner: input.actor_id, via: input.via ?? "button" });
  return { ok: true, row: added.row, gate: false };
}

/**
 * Remove takes a writer's file out of the reading for all the expert's open questions on the RFP.
 * The row stays, so an answer already recorded with it keeps the file and its Download; no recorded
 * answer is touched. A reading that lands later leaves it removed.
 */
export function removeWriterFile(db: Db, input: { rfp_id: string; expert_file_read_id: string; actor_id: string }): { ok: true; message: string } | Refused {
  const row = db
    .select()
    .from(expert_file_reads)
    .where(and(eq(expert_file_reads.expert_file_read_id, input.expert_file_read_id), eq(expert_file_reads.rfp_id, input.rfp_id)))
    .get();
  if (!row || row.uploaded_via !== "writer") return { ok: false, message: "That file is not one a writer added on this RFP." };
  if (row.status === "removed") return { ok: true, message: `${row.file_name} is already removed.` };
  db.transaction((tx) => {
    tx.update(expert_file_reads).set({ status: "removed" }).where(eq(expert_file_reads.expert_file_read_id, row.expert_file_read_id)).run();
    recordEvent(tx, {
      correlation_id: `expert-file-${row.expert_file_read_id}`,
      rfp_id: row.rfp_id,
      event_type: "sme_question.file_removed",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "expert_file_read",
      related_object_id: row.expert_file_read_id,
      previous_state: row.status,
      new_state: "removed",
      metadata: { file_name: row.file_name, sme_person_id: row.sme_person_id, sent_with: sentWith(row) },
    });
  });
  return { ok: true, message: `Removed ${row.file_name}.` };
}

/**
 * The files a writer records with one answer, checked on the server: each on this RFP, for this
 * question's expert, added by a writer, not removed, and not yet recorded with this question; a gate
 * question takes only the files kept for it, any other question only files Signet reads. Any that
 * fails refuses them all.
 */
export function filesForRecord(db: Db, input: { rfp_id: string; sme_question_id: string; expert_file_read_ids: readonly string[] }): ExpertFileRow[] | Refused {
  const ids = [...new Set(input.expert_file_read_ids)];
  if (!ids.length) return [];
  if (ids.length > WRITER_FILE_LIMIT) return { ok: false, message: `An answer can carry up to ${WRITER_FILE_LIMIT} files.` };
  const scope = writerScope(db, input.rfp_id, input.sme_question_id);
  if ("ok" in scope) return scope;
  const rows = db.select().from(expert_file_reads).where(inArray(expert_file_reads.expert_file_read_id, ids)).all();
  const ok = (r: ExpertFileRow | undefined): r is ExpertFileRow =>
    !!r &&
    r.rfp_id === scope.rfp_id &&
    r.sme_person_id === scope.person_id &&
    r.uploaded_via === "writer" &&
    r.status !== "removed" &&
    !sentWith(r).includes(scope.question.sme_question_id) &&
    (scope.gate ? r.status === "kept" && keptFor(r).includes(scope.question.sme_question_id) : r.status !== "kept");
  const got = ids.map((id) => rows.find((r) => r.expert_file_read_id === id));
  if (!got.every(ok)) return { ok: false, message: NOT_HERE };
  return got as ExpertFileRow[];
}

/** After the answer is recorded: each file is marked as sent with this one question. */
export function markRecorded(db: Db, rows: readonly ExpertFileRow[], sme_question_id: string, now: Date = new Date()) {
  for (const r of rows) markFileSent(db, r.expert_file_read_id, [sme_question_id], now, { [sme_question_id]: "" });
}

export interface WriterFile {
  id: string;
  name: string;
  status: ExpertFileRow["status"];
  /** The sentence for a failed reading, with the next act. */
  failure: string | null;
  added_by: string;
}

export interface WriterFiles {
  gate: boolean;
  /** The expert's first and full name, for the page's words. */
  expert: { first: string; name: string };
  files: WriterFile[];
  /** Across the files: reading while any is, else read (kept on a gate). */
  status: "none" | "reading" | "read" | "failed" | "kept";
  /** The lines Signet found in the files for this question, each naming its file. */
  lines: Array<{ text: string; page: number | null; file_name: string }>;
  full: boolean;
}

/**
 * What the writer's page shows on one open question: the writer files that still serve it, and the
 * lines Signet found in them for this question. Signet's reading, never the expert's words.
 */
export function writerFiles(db: Db, rfp_id: string, sme_question_id: string): WriterFiles | null {
  const scope = writerScope(db, rfp_id, sme_question_id);
  if ("ok" in scope) return null;
  const live = liveFiles(db, scope);
  const here = live.filter((f) => f.still.includes(sme_question_id) && (scope.gate ? f.row.status === "kept" : f.row.status !== "kept"));
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, scope.person_id)).get()?.name ?? "the expert";
  const writer = (id: string) => firstName(actorName(id));
  const files = here.map(({ row }) => ({
    id: row.expert_file_read_id,
    name: row.file_name,
    status: row.status,
    failure: row.status === "failed" && row.failure ? refusalWords(row.failure, writer(row.uploaded_by)).replace(", or write your reply", ", or paste what they said") : null,
    added_by: row.uploaded_by,
  }));
  const lines = here.flatMap(({ row }) => {
    const r = row.status === "read" ? row.results?.find((x) => x.sme_question_id === sme_question_id && x.answered) : undefined;
    return (r?.quotes ?? []).map((q) => ({ text: q.text, page: q.page, file_name: row.file_name }));
  });
  const rows = here.map((f) => f.row);
  const status = !rows.length
    ? "none"
    : rows.some((r) => r.status === "reading")
      ? "reading"
      : rows.every((r) => r.status === "kept")
        ? "kept"
        : rows.every((r) => r.status === "failed")
          ? "failed"
          : "read";
  return { gate: scope.gate, expert: { first: firstName(name), name }, files, status, lines, full: live.length >= WRITER_FILE_LIMIT };
}

const nameList = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * What "Put these lines in the box" puts in the record box: each line as a quote with where it is,
 * then the files it came from and who sent them. Never Signet's answer; the writer edits it, and
 * nothing is recorded until they press Record answer.
 */
export function linesForBox(v: Pick<WriterFiles, "lines" | "files" | "expert">): string {
  if (!v.lines.length) return "";
  const quotes = v.lines.map((l) => `“${l.text}” (${[l.page != null ? `page ${l.page}` : null, l.file_name].filter(Boolean).join(", ")})`);
  const names = [...new Set(v.lines.map((l) => l.file_name))];
  return [...quotes, `From the ${names.length > 1 ? "files" : "file"} ${nameList(names)} that ${v.expert.name} sent by email.`].join("\n\n");
}
