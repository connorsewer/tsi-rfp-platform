import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { expert_file_reads, jobs, requirements, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { isDone } from "@/lib/rfp/lifecycle";
import { readInstant } from "@/lib/time/zone";
import { actorName } from "@/lib/shell/people";
import { firstName } from "@/lib/text/first-name";
import { deskEntries, deskLapsed } from "./expert-desk";
import { pageLapsed } from "./expert-page";
import { asksAboutGate } from "./gate-verdicts";
import { MEETS_WORDS, wordsMissing, type VerdictWord } from "./verdict-words";
import { deskByToken, pageByToken, recordExpertAnswer, resolveReviewLink, RFP_CLOSED_FOR_EXPERT } from "./review-links";
import { addExpertFile, EXPERT_FILES_PER_REPLY, markFileSent, readExpertFile, refusalWords, replyFromFiles, type ExpertFileRow } from "./expert-files";

/**
 * D-337 on an expert's link. What a link may send a file for is exactly its open questions on one
 * RFP: a question's own link reads against that question, an RFP link (D-212) or a person's page
 * (D-273, one RFP card at a time) against the open questions on it. The reading runs in the
 * background, charged to the person who sent the link. A send records through each question's own
 * request, as the expert, exactly as a typed reply.
 */

export const FILE_READ_KIND = "expert_file_read";

export interface FileScope {
  rfp_id: string;
  person_id: string;
  /** Who sent the link: the reading is charged to them, and refusals name them. */
  requester: string;
  /** Each open question on the scope, with the token its reply records through, in the order shown. */
  questions: Array<{ sme_question_id: string; token: string }>;
}

type Refused = { ok: false; message: string };

/** The RFP is sent, closed or past its deadline: nothing more is asked of the expert on it. */
export function moot(db: Db, rfp_id: string, now: Date): boolean {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || isDone(rfp.lifecycle_state)) return true;
  const at = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  return !!at && at.getTime() < now.getTime();
}

/**
 * Open questions only. Not those asked inside a document sent whole (D-270 has its own page), and
 * not a gate's: only the expert's own "We meet this" passes a gate (D-271), and a file cannot say it.
 */
const OPEN = ["awaiting_response", "overdue", "approved_for_dispatch"] as const;

function openAsks(db: Db, rows: Array<{ id: string; token: string }>) {
  if (!rows.length) return [];
  const open = new Set(
    db
      .select()
      .from(sme_questions)
      .where(and(inArray(sme_questions.sme_question_id, rows.map((r) => r.id)), inArray(sme_questions.status, [...OPEN])))
      .all()
      .filter((q) => !q.expert_document_id && !asksAboutGate(db, q))
      .map((q) => q.sme_question_id),
  );
  return rows.filter((r) => open.has(r.id)).map((r) => ({ sme_question_id: r.id, token: r.token }));
}

/**
 * What a token may send a file for. `rfp_id` picks the RFP card on a person's page and is ignored
 * elsewhere. A spent, withdrawn or expired link, or a moot RFP, may send nothing.
 */
export function fileScope(db: Db, token: string, rfp_id: string | null = null, now: Date = new Date()): FileScope | Refused {
  const gone: Refused = { ok: false, message: "This link cannot take a file now. Ask the person who sent it." };
  const link = resolveReviewLink(db, token, now);
  if (link.state !== "unknown") {
    // D-612: a tab left open after the RFP closed is told so, not that the link cannot take a file.
    if (link.state === "closed") return { ok: false, message: RFP_CLOSED_FOR_EXPERT };
    if (link.state !== "open" || link.request.target_type !== "sme_question") return gone;
    const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, link.request.target_id)).get();
    if (!q || moot(db, q.rfp_id, now)) return gone;
    return { rfp_id: q.rfp_id, person_id: link.request.reviewer_person_id, requester: link.request.requested_by, questions: openAsks(db, [{ id: q.sme_question_id, token }]) };
  }
  const desk = deskByToken(db, token);
  const page = desk ? null : pageByToken(db, token);
  const held = desk ? { rfp_id: desk.rfp_id, person_id: desk.person_id, created_by: desk.created_by } : page && rfp_id ? { rfp_id, person_id: page.person_id, created_by: page.created_by } : null;
  if (!held || (desk && (desk.status === "revoked" || deskLapsed(desk, now))) || (page && (page.status === "revoked" || pageLapsed(page, now)))) return gone;
  if (moot(db, held.rfp_id, now)) return gone;
  const entries = deskEntries(db, { rfp_id: held.rfp_id, person_id: held.person_id }, token, now).flatMap((e) =>
    e.kind === "question" && e.link.state === "open" ? [{ id: e.link.request.target_id, token: e.token }] : [],
  );
  return { rfp_id: held.rfp_id, person_id: held.person_id, requester: held.created_by, questions: openAsks(db, entries) };
}

/**
 * D-337b1. A gate question's own link may carry supporting files with its verdict. They are kept and
 * never read, and they never decide the gate: only the expert's own verdict does (D-271).
 */
export function gateFileScope(db: Db, token: string, now: Date = new Date()): (FileScope & { gate: true }) | Refused {
  const gone: Refused = { ok: false, message: "This link cannot take a file now. Ask the person who sent it." };
  const link = resolveReviewLink(db, token, now);
  if (link.state === "closed") return { ok: false, message: RFP_CLOSED_FOR_EXPERT };
  if (link.state !== "open" || link.request.target_type !== "sme_question") return gone;
  const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, link.request.target_id)).get();
  if (!q || moot(db, q.rfp_id, now) || q.expert_document_id || !OPEN.includes(q.status as (typeof OPEN)[number]) || !asksAboutGate(db, q)) return gone;
  return { rfp_id: q.rfp_id, person_id: link.request.reviewer_person_id, requester: link.request.requested_by, questions: [{ sme_question_id: q.sme_question_id, token }], gate: true };
}

/** Starts the reading in the background, charged to `spend_owner`. */
export function readInBackground(db: Db, gateway: AiGateway, row: ExpertFileRow, input: { sme_question_ids: readonly string[]; spend_owner: string; via?: "button" | "ask" }) {
  enqueue(
    db,
    {
      kind: FILE_READ_KIND,
      rfp_id: row.rfp_id,
      correlation_id: `expert-file-${row.expert_file_read_id}`,
      progress_message: "Reading an expert's file",
      payload: { expert_file_read_id: row.expert_file_read_id, sme_question_ids: [...input.sme_question_ids], spend_owner: input.spend_owner, via: input.via ?? "button" },
    },
    { gateway },
  );
}

defineJobKind(FILE_READ_KIND, {
  run: async ({ db, gateway, job }) => {
    const p = job.payload as { expert_file_read_id: string; sme_question_ids: string[] };
    await readExpertFile(db, gateway, { expert_file_read_id: p.expert_file_read_id, sme_question_ids: p.sme_question_ids, correlation_id: job.correlation_id });
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: "Read", finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
  // A reading interrupted part way is read again; one already read is left alone.
  again: (db, job) => {
    const id = (job.payload as { expert_file_read_id?: string }).expert_file_read_id;
    const row = id ? db.select({ status: expert_file_reads.status }).from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, id)).get() : undefined;
    return row?.status === "reading" ? job.payload : null;
  },
  limit: 2,
});

/** The expert sends a file on their link: it is checked and kept, and Signet starts reading it. */
export function addFileOnLink(
  db: Db,
  gateway: AiGateway,
  input: { token: string; rfp_id?: string | null; file_name: string; buffer: Buffer; gate?: boolean; now?: Date; root?: string },
): { ok: true; row: ExpertFileRow } | Refused {
  const scope = input.gate ? gateFileScope(db, input.token, input.now) : fileScope(db, input.token, input.rfp_id ?? null, input.now);
  if ("ok" in scope) return scope;
  if (!scope.questions.length) return { ok: false, message: "Nothing on this link is waiting for an answer." };
  const added = addExpertFile(db, {
    rfp_id: scope.rfp_id,
    sme_person_id: scope.person_id,
    file_name: input.file_name,
    buffer: input.buffer,
    via: "expert_link",
    uploaded_by: scope.person_id,
    keep: !!input.gate,
    writer: firstName(actorName(scope.requester)),
    now: input.now,
    root: input.root,
  });
  if (!added.ok) return { ok: false, message: added.message };
  if (input.gate) return added;
  readInBackground(db, gateway, added.row, { sme_question_ids: scope.questions.map((q) => q.sme_question_id), spend_owner: scope.requester });
  return added;
}

/** A file this link sent, and only that: same RFP, same person, not yet sent. */
export function fileOnLink(db: Db, scope: FileScope, expert_file_read_id: string): ExpertFileRow | null {
  const row = db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, expert_file_read_id)).get();
  if (!row || row.rfp_id !== scope.rfp_id || row.sme_person_id !== scope.person_id || row.uploaded_via !== "expert_link") return null;
  return row;
}

/** The files one reply carries, each this link's and not yet sent, at most five. A refusal names what to do. */
function replyFiles(db: Db, scope: FileScope, ids: readonly string[]): ExpertFileRow[] | Refused {
  const unique = [...new Set(ids)];
  if (!unique.length) return { ok: false, message: "Send the file again. Signet cannot find it on this link." };
  if (unique.length > EXPERT_FILES_PER_REPLY) return { ok: false, message: `You can send up to ${EXPERT_FILES_PER_REPLY} files in one reply. Remove a file to add another.` };
  const rows = unique.map((id) => fileOnLink(db, scope, id));
  if (rows.some((r) => !r)) return { ok: false, message: "Send the file again. Signet cannot find it on this link." };
  if (rows.some((r) => r!.sent_at)) return { ok: false, message: "This file is already sent." };
  return rows as ExpertFileRow[];
}

/**
 * The expert sends their reply with up to five files: for each open question on the scope, what they
 * typed and the files' own lines Signet found for it (never Signet's answer), through that question's
 * own request. A question with nothing to record is left open. Works while Signet is still reading.
 */
export function sendFileOnLink(
  db: Db,
  input: { token: string; rfp_id?: string | null; expert_file_read_ids: readonly string[]; lines: Record<string, string>; now?: Date },
): { ok: true; sent: string[]; rfp_id: string; message: string } | Refused {
  const now = input.now ?? new Date();
  const scope = fileScope(db, input.token, input.rfp_id ?? null, now);
  if ("ok" in scope) return scope;
  const rows = replyFiles(db, scope, input.expert_file_read_ids);
  if ("ok" in rows) return rows;
  if (rows.some((r) => r.status === "kept")) return { ok: false, message: "Send the file again. Signet cannot find it on this link." };
  const replies = scope.questions.flatMap((q) => {
    const text = replyFromFiles(rows, q.sme_question_id, input.lines[q.sme_question_id] ?? "");
    return text ? [{ ...q, text }] : [];
  });
  if (!replies.length) return { ok: false, message: "Write one line for a question, or add another file." };
  const ids = rows.map((r) => r.expert_file_read_id);
  const sent: string[] = [];
  for (const r of replies) {
    const done = recordExpertAnswer(db, { token: r.token, answer_text: r.text, expert_file_read_ids: ids, now });
    if (done.ok) sent.push(r.sme_question_id);
  }
  if (!sent.length) return { ok: false, message: "Your replies were already recorded." };
  for (const id of ids) markFileSent(db, id, sent, now, input.lines);
  const left = scope.questions.length - sent.length;
  return { ok: true, sent, rfp_id: scope.rfp_id, message: `Sent. ${sent.length === 1 ? "1 reply is" : `${sent.length} replies are`} recorded${left ? `, and ${left === 1 ? "1 question is" : `${left} questions are`} still waiting` : ""}.` };
}

/**
 * D-337b1. A gate verdict sent with supporting files. The verdict is required and is the expert's own;
 * the files go with it, kept for TSI to check, and never decide the gate.
 */
export function sendGateFiles(
  db: Db,
  input: { token: string; verdict: VerdictWord | null; note: string; expert_file_read_ids: readonly string[]; gate_choices?: Record<string, string> | null; now?: Date },
): { ok: true; rfp_id: string; message: string } | Refused {
  const now = input.now ?? new Date();
  const scope = gateFileScope(db, input.token, now);
  if ("ok" in scope) return scope;
  if (!input.verdict) return { ok: false, message: "Choose We meet this, We cannot meet this as written, or This is not ours first." };
  const missing = wordsMissing(input.verdict, input.note);
  if (missing) return { ok: false, message: missing };
  const rows = replyFiles(db, scope, input.expert_file_read_ids);
  if ("ok" in rows) return rows;
  if (rows.some((r) => r.status !== "kept")) return { ok: false, message: "Send the file again. Signet cannot find it on this link." };
  const q = scope.questions[0];
  const text = replyFromFiles(rows, q.sme_question_id, input.note.trim() || MEETS_WORDS)!;
  const ids = rows.map((r) => r.expert_file_read_id);
  const done = recordExpertAnswer(db, { token: input.token, answer_text: text, verdict: input.verdict, gate_choices: input.gate_choices, expert_file_read_ids: ids, now });
  if (!done.ok) return { ok: false, message: done.message };
  for (const id of ids) markFileSent(db, id, [q.sme_question_id], now, { [q.sme_question_id]: input.note.trim() || MEETS_WORDS });
  return { ok: true, rfp_id: scope.rfp_id, message: done.message };
}

export interface ReadingRow {
  sme_question_id: string;
  /** The question's subject, with its number in the buyer's document when it has one. */
  name: string;
  found: boolean;
  /** The files' own lines; `file_name` is set when the reply has several files. */
  quotes: Array<{ text: string; page: number | null; file_name: string | null }>;
}

export interface ReplyFile {
  expert_file_read_id: string;
  file_name: string;
  status: ExpertFileRow["status"];
  /** The sentence for a failed reading, with the next act. */
  failure: string | null;
}

export interface FileReading {
  files: ReplyFile[];
  /** Across the files: reading while any is, failed when every one failed, kept for a gate's files, else read. */
  status: ExpertFileRow["status"];
  sent: boolean;
  rows: ReadingRow[];
  found: number;
  /** Files that could not be read. */
  failed: number;
}

/**
 * What the link shows of Signet's reading of a reply's files: per open question, found or not, with
 * the files' own lines. Never Signet's answer. Ids that are not this link's are left out.
 */
export function fileReading(db: Db, scope: FileScope, expert_file_read_ids: readonly string[]): FileReading | null {
  const got = [...new Set(expert_file_read_ids)].slice(0, EXPERT_FILES_PER_REPLY).flatMap((id) => {
    const r = fileOnLink(db, scope, id);
    return r ? [r] : [];
  });
  if (!got.length) return null;
  const many = got.length > 1;
  const ids = scope.questions.map((q) => q.sme_question_id);
  const qs = ids.length ? db.select().from(sme_questions).where(inArray(sme_questions.sme_question_id, ids)).all() : [];
  const labels = new Map(
    qs.length
      ? db
          .select({ id: requirements.requirement_id, label: requirements.source_label })
          .from(requirements)
          .where(inArray(requirements.requirement_id, qs.flatMap((q) => (q.requirement_id ? [q.requirement_id] : []))))
          .all()
          .map((r) => [r.id, r.label] as const)
      : [],
  );
  const rows = ids.flatMap((id) => {
    const q = qs.find((x) => x.sme_question_id === id);
    if (!q) return [];
    const label = q.requirement_id ? labels.get(q.requirement_id) : null;
    const quotes = got.flatMap((f) => {
      const r = f.status === "read" ? f.results?.find((x) => x.sme_question_id === id && x.answered) : undefined;
      return (r?.quotes ?? []).map((x) => ({ text: x.text, page: x.page, file_name: many ? f.file_name : null }));
    });
    return [{ sme_question_id: id, name: label ? `${label}: ${q.subject}` : q.subject, found: quotes.length > 0, quotes }];
  });
  const writer = firstName(actorName(scope.requester));
  const files = got.map((f) => ({ expert_file_read_id: f.expert_file_read_id, file_name: f.file_name, status: f.status, failure: f.status === "failed" && f.failure ? refusalWords(f.failure, writer) : null }));
  const status: ExpertFileRow["status"] = got.some((f) => f.status === "reading")
    ? "reading"
    : got.every((f) => f.status === "failed")
      ? "failed"
      : got.every((f) => f.status === "kept")
        ? "kept"
        : "read";
  return { files, status, sent: got.every((f) => !!f.sent_at), rows, found: rows.filter((r) => r.found).length, failed: got.filter((f) => f.status === "failed").length };
}
