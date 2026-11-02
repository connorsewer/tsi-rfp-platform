import { and, desc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";

export * from "./question-print-words";

/**
 * D-342. Whether a question's words and its label print in the Word response above its answer. Every
 * question's do unless a writer says otherwise: some RFPs ask for answers without the questions written
 * again, and a writer may add a question only to hold text under a heading (Oakland #120, "Delete
 * question upon export"). Left out, only the answer prints, in its place under its heading; Draft and
 * Writing still show the words to the writer. Stored as `requirements.question_print`: null is included,
 * false is left out, so a row nobody touched reads as it always did.
 */

type Row = typeof requirements.$inferSelect;

/** Whether the question's words print above its answer. */
export const printsQuestion = (r: Pick<Row, "question_print">): boolean => r.question_print !== false;

/** Who last set it on each question, from the events: the column holds only the value. A question added with its words left out counts its adding. */
export function questionPrintSetters(db: Db, rfp_id: string, roster?: Map<string, string>): Map<string, { by: string; at: string }> {
  const out = new Map<string, { by: string; at: string }>();
  const rows = db
    .select({ id: workflow_events.related_object_id, type: workflow_events.event_type, by: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["requirement.question_print_set", "requirement.added"])))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const e of rows) {
    if (!e.id || out.has(e.id)) continue;
    if (e.type === "requirement.added" && (e.metadata as { question_print?: boolean } | null)?.question_print !== false) continue;
    out.set(e.id, { by: actorName(e.by, roster), at: e.at });
  }
  return out;
}

export interface QuestionPrintResult {
  ok: boolean;
  message: string;
}

/** The question the setting is for, or why there is none. */
export function questionRow(db: Db, rfp_id: string, requirement_id: string): Row | string {
  const r = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.requirement_id, requirement_id), eq(requirements.rfp_id, rfp_id)))
    .get();
  if (!r || r.status === "not_applicable") return "That question is no longer on the list. Reload and try again.";
  if (r.kind !== "question") return "Only a question has words that print above an answer. Mark the row a question first.";
  return r;
}

export const alreadySaid = (print: boolean) => (print ? "Nothing changed: its words are already in the response." : "Nothing changed: its words are already left out of the response.");

function write(db: Db, principal: Principal, r: Row, after: false | null, reason?: string, extra: Record<string, unknown> = {}) {
  db.update(requirements).set({ question_print: after }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  appendEvent(db, principal, {
    rfp_id: r.rfp_id,
    event_type: "requirement.question_print_set",
    previous_state: r.question_print === false ? "left_out" : "included",
    new_state: after === false ? "left_out" : "included",
    ...(reason ? { reason } : {}),
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { label: r.source_label, before: r.question_print ?? null, after, ...extra },
  });
}

/** A writer says whether one question's words print above its answer. */
export function setQuestionPrint(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; print: boolean }): QuestionPrintResult {
  const r = questionRow(db, input.rfp_id, input.requirement_id);
  if (typeof r === "string") return { ok: false, message: r };
  if (printsQuestion(r) === input.print) return { ok: false, message: alreadySaid(input.print) };
  write(db, principal, r, input.print ? null : false);
  return { ok: true, message: input.print ? "The question's words are in the response again." : "The question's words are left out of the response. Only the answer is included." };
}

/** A setting Ask made goes back, while the question still has the one it was given. */
const reverseQuestionPrint: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: boolean | null; after?: boolean | null };
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  if (!r || r.status === "not_applicable") return { ok: false, why: "That question is no longer on the list, so there is nothing to put back." };
  if ((r.question_print ?? null) !== (m.after ?? null)) return { ok: false, why: "Whether its words are in the response has changed since, so it stays as it is now." };
  write(db, by.principal, r, m.before === false ? false : null, by.reason ?? UNDID, reverses(e, by));
  return { ok: true };
};

export const QUESTION_PRINT_REVERSERS = {
  "requirement.question_print_set": reverseQuestionPrint,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
