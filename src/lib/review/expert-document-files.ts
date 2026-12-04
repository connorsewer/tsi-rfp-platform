import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { expert_file_reads, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { actorName } from "@/lib/shell/people";
import { firstName } from "@/lib/text/first-name";
import { documentByLink, documentFiles, saveDocumentAnswer } from "./expert-document-view";
import { ANSWERABLE } from "./sme";
import { moot } from "./expert-file-link";
import { addExpertFile, EXPERT_FILE_MAX_MB, EXPERT_FILES_PER_REPLY, markFileSent, type AddRefusal, type ExpertFileRow } from "./expert-files";
import { askKind } from "./ask-kinds";

export { documentFiles };

/**
 * D-399. A section sent "only confirm" may carry files beside the person's one answer: most often the
 * buyer's form, completed and signed (Nikki, Minnesota Attachment D). Like a gate's supporting files
 * (D-337b1) they are kept and never read, and they never decide a gate: only the person's own verdict
 * does. They save as they go, like the answer, and go with the section's one question, so Review ›
 * Expert questions shows them with the reply. The page lists only this send's files.
 */

type Refused = { ok: false; message: string };

export interface DocumentFileScope {
  form: boolean;
  rfp_id: string;
  person_id: string;
  requester: string;
  sme_question_id: string;
}

/** Whether this link may add a file to this send now: an open "only confirm" send, its question still theirs, the RFP not moot. */
export function documentFileScope(db: Db, token: string, expert_document_id: string, now: Date = new Date()): DocumentFileScope | Refused {
  const found = documentByLink(db, token, expert_document_id, now);
  if ("message" in found) return { ok: false, message: found.message };
  const { doc } = found;
  // D-412: a form sent to fill in takes the completed copy the same way.
  if (!askKind(doc.ask_kind).takesFiles) return { ok: false, message: "This review cannot take a file. Ask the person who sent it." };
  if (doc.closed_at) return { ok: false, message: `${actorName(doc.closed_by)} closed this review, so files cannot change. Ask them if something needs to.` };
  if (moot(db, doc.rfp_id, now)) return { ok: false, message: "This RFP is closed or past its deadline, so it cannot take a file now." };
  const q = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.expert_document_id, doc.expert_document_id), eq(sme_questions.sme_person_id, doc.person_id)))
    .all()
    .find((x) => ANSWERABLE.has(x.status));
  if (!q) return { ok: false, message: "That one was taken off your list." };
  return { form: askKind(doc.ask_kind).form, rfp_id: doc.rfp_id, person_id: doc.person_id, requester: doc.created_by, sme_question_id: q.sme_question_id };
}

/** Keeps one file with the send's question, as the person the link names. Never read, so never charged. */
export function addDocumentFile(
  db: Db,
  input: { token: string; expert_document_id: string; file_name: string; buffer: Buffer; now?: Date; root?: string },
): { ok: true; row: ExpertFileRow } | Refused {
  const now = input.now ?? new Date();
  const scope = documentFileScope(db, input.token, input.expert_document_id, now);
  if ("ok" in scope) return scope;
  if (documentFiles(db, scope).length >= EXPERT_FILES_PER_REPLY) return { ok: false, message: `You can add up to ${EXPERT_FILES_PER_REPLY} files. Remove one to add another.` };
  const writer = firstName(actorName(scope.requester));
  const added = addExpertFile(db, {
    rfp_id: scope.rfp_id,
    sme_person_id: scope.person_id,
    file_name: input.file_name,
    buffer: input.buffer,
    via: "expert_link",
    uploaded_by: scope.person_id,
    keep: true,
    writer,
    now,
    root: input.root,
  });
  if (!added.ok) return { ok: false, message: keptRefusal(added.code, writer) };
  // It goes with the section's one question at once: the answer it sits beside saves as it goes too.
  markFileSent(db, added.row.expert_file_read_id, [scope.sme_question_id], now);
  // D-412: a completed form sent back answers its one question, so it stops counting as waiting or late.
  if (scope.form) {
    const saved = saveDocumentAnswer(db, { token: input.token, expert_document_id: input.expert_document_id, sme_question_id: scope.sme_question_id, answer: `Sent back the completed form: ${added.row.file_name}.`, now });
    if (!saved.ok) return saved;
  }
  return { ok: true, row: db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, added.row.expert_file_read_id)).get()! };
}

/** A kept file is never read, so its refusals say "keeps", never "reads", and point to the sender. */
export function keptRefusal(code: AddRefusal["code"], writer: string): string {
  switch (code) {
    case "too_large":
      return `This file is over ${EXPERT_FILE_MAX_MB} MB. Save a smaller copy, or send it to ${writer}.`;
    case "wrong_type":
      return `Signet keeps PDF, Word, Excel and text files. Save the file as one of these, or send it to ${writer}.`;
    case "daily_limit":
      return `This link cannot take more files today. Send the file to ${writer}.`;
    case "bad_file":
    case "empty":
      return `Signet cannot open this file. Save it again, or send it to ${writer}.`;
  }
}

/**
 * Takes one of this send's files off it, as the person the link names. TSI keeps the stored file and the
 * record that it was sent; Review › Expert questions stops showing it with the answer.
 */
export function removeDocumentFile(db: Db, input: { token: string; expert_document_id: string; expert_file_read_id: string; now?: Date }): { ok: true; message: string } | Refused {
  const scope = documentFileScope(db, input.token, input.expert_document_id, input.now);
  if ("ok" in scope) return scope;
  const row = documentFiles(db, scope).find((f) => f.expert_file_read_id === input.expert_file_read_id);
  if (!row) return { ok: false, message: "That file is not on this review. Reload the page." };
  db.transaction((tx) => {
    tx.update(expert_file_reads).set({ status: "removed" }).where(eq(expert_file_reads.expert_file_read_id, row.expert_file_read_id)).run();
    recordEvent(tx, {
      correlation_id: `expert-file-${row.expert_file_read_id}`,
      rfp_id: row.rfp_id,
      event_type: "sme_question.file_removed",
      actor_type: "user",
      actor_id: scope.person_id,
      related_object_type: "expert_file_read",
      related_object_id: row.expert_file_read_id,
      previous_state: row.status,
      new_state: "removed",
      metadata: { file_name: row.file_name, sme_person_id: row.sme_person_id, sent_with: [scope.sme_question_id], expert_document_id: input.expert_document_id, via: "review_link" },
    });
  });
  return { ok: true, message: `Removed ${row.file_name}. ${firstName(actorName(scope.requester))} no longer sees it with your answer.` };
}
