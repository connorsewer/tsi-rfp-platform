import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/domain/events";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { statementSplitterTask } from "@/lib/ai-gateway/tasks/statement-splitter";
import { expert_statement_answers, expert_statements, response_items, sme_questions } from "@/lib/domain/schema";
import { stripMarkersKeepLines } from "@/lib/write/citations";
import { asksAboutGate } from "./gate-verdicts";
import { STATEMENT_LIMIT, type ExpertStatement, type ShownStatement, type StatementChoice } from "./statement-words";

export * from "./statement-words";

/**
 * D-338. Short statements an expert checks with Yes, No or Change instead of writing. Signet makes
 * them from the question's draft answer (AI-TASK-043), keeping only those whose source words are in
 * the draft, or a writer writes them; a writer sees every one before the expert does. Nothing here
 * answers for an expert: their choices come only through their own link (`answerStatements`).
 *
 * Statements are one table and their answers another, append-only, one row per person who answered,
 * so answers from more people (who prepared, who signed) can be added later without a new shape.
 * Removing a statement keeps its row with `removed_at`. Gate questions get none (D-271).
 */

type Refused = { ok: false; message: string };
type QuestionRow = typeof sme_questions.$inferSelect;

/** Statements can change until the question is answered; Signet makes them only before it is sent. */
const CHANGEABLE = new Set(["draft", "pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"]);
const BEFORE_SENT = new Set(["draft", "pending_dispatch_approval"]);
const TEXT_MAX = 300;

/** The words a quote check compares: case, spacing and curly quotes aside. */
const plain = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The question's draft answer as the expert's page shows it: the latest version for its requirement. */
export function draftFor(db: Db, q: Pick<QuestionRow, "requirement_id" | "response_item_id">): string | null {
  const row = q.requirement_id
    ? db.select({ text: response_items.response_text }).from(response_items).where(eq(response_items.requirement_id, q.requirement_id)).orderBy(desc(response_items.version)).get()
    : q.response_item_id
      ? db.select({ text: response_items.response_text }).from(response_items).where(eq(response_items.response_item_id, q.response_item_id)).get()
      : undefined;
  const text = row?.text ? stripMarkersKeepLines(row.text).trim() : "";
  return text || null;
}

/** Whether a question can carry statements at all: on this RFP, not a gate, not inside a document sent whole. */
export function statementQuestion(db: Db, rfp_id: string, sme_question_id: string): QuestionRow | Refused {
  const q = db.select().from(sme_questions).where(and(eq(sme_questions.sme_question_id, sme_question_id), eq(sme_questions.rfp_id, rfp_id))).get();
  if (!q) return { ok: false, message: "That expert question is not on this RFP." };
  if (q.expert_document_id) return { ok: false, message: "This question is part of a document sent whole, so it takes no statements." };
  if (asksAboutGate(db, q)) return { ok: false, message: "A gate question takes no statements. The expert says whether TSI meets it." };
  if (!CHANGEABLE.has(q.status)) return { ok: false, message: q.status === "answered" ? "The expert already answered, so the statements cannot change." : "This question is withdrawn." };
  return q;
}

const active = (db: Db | Tx, sme_question_id: string) =>
  db
    .select()
    .from(expert_statements)
    .where(and(eq(expert_statements.sme_question_id, sme_question_id), isNull(expert_statements.removed_at)))
    .orderBy(asc(expert_statements.position))
    .all();

function answersOf(db: Db | Tx, ids: readonly string[]) {
  if (!ids.length) return new Map<string, typeof expert_statement_answers.$inferSelect>();
  const rows = db.select().from(expert_statement_answers).where(inArray(expert_statement_answers.statement_id, [...ids])).orderBy(asc(expert_statement_answers.answered_at)).all();
  // The latest answer for each statement; earlier ones stay as the record.
  return new Map(rows.map((r) => [r.statement_id, r]));
}

/** A question's statements as writers see them, with the draft's words and each answer. */
export function statementsFor(db: Db, sme_question_id: string): ShownStatement[] {
  const rows = active(db, sme_question_id);
  const answers = answersOf(
    db,
    rows.map((r) => r.statement_id),
  );
  return rows.map((r) => {
    const a = answers.get(r.statement_id);
    return {
      id: r.statement_id,
      position: r.position,
      text: r.text,
      source: r.source,
      changed_by: r.edited || !r.ai_run_id ? r.set_by : null,
      answer: a ? { answer: a.answer, correction: a.correction, at: a.answered_at } : null,
    };
  });
}

/** What the expert's page gets: the words and their own answers, nothing else. */
export function expertStatementsFor(db: Db, sme_question_id: string): ExpertStatement[] {
  return statementsFor(db, sme_question_id).map((s) => ({ id: s.id, position: s.position, text: s.text, answer: s.answer ? { answer: s.answer.answer, correction: s.answer.correction } : null }));
}

/** Which statements Signet's reading keeps: each source copied from the draft, no repeats, at most six. */
export function heldToDraft(statements: ReadonlyArray<{ text: string; source: string }>, draft: string): Array<{ text: string; source: string }> {
  const d = plain(draft);
  const seen = new Set<string>();
  const kept: Array<{ text: string; source: string }> = [];
  for (const s of statements) {
    const text = s.text.trim().slice(0, TEXT_MAX);
    if (text.length < 3 || !d.includes(plain(s.source)) || seen.has(plain(text))) continue;
    seen.add(plain(text));
    kept.push({ text, source: s.source.trim() });
    if (kept.length === STATEMENT_LIMIT) break;
  }
  return kept;
}

/**
 * Signet makes statements from the draft answer, charged to the writer who asked, and puts them on
 * the question in place of any it has. Only before the question is sent: once the expert has it, a
 * writer writes or edits statements by hand, so the expert never sees words no person read.
 */
export async function makeStatements(
  db: Db,
  gateway: AiGateway,
  input: { rfp_id: string; sme_question_id: string; actor_id: string; correlation_id: string; via?: "button" | "ask"; now?: Date },
): Promise<{ ok: true; statements: ShownStatement[]; message: string } | Refused> {
  const q = statementQuestion(db, input.rfp_id, input.sme_question_id);
  if ("ok" in q) return q;
  if (!BEFORE_SENT.has(q.status)) return { ok: false, message: "The expert already has this question. Write or edit the statements yourself." };
  const draft = draftFor(db, q);
  if (!draft) return { ok: false, message: NO_DRAFT };
  const run = await gateway.generate(
    statementSplitterTask,
    { sme_question_id: q.sme_question_id, question: `${q.subject}\n${q.body}`, draft },
    { rfp_id: q.rfp_id, correlation_id: input.correlation_id, spend_owner: input.actor_id, via: input.via ?? "button" },
  );
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, message: "Signet could not make statements just now. Try again, or write your own." };
  const kept = heldToDraft(run.output.result.statements, draft);
  if (!kept.length) return { ok: false, message: "Signet found nothing in the draft that answers this question. Write your own statements, or change the draft first." };
  const done = putStatements(db, q, kept.map((k) => ({ text: k.text, source: k.source })), { actor_id: input.actor_id, ai_run_id: run.ai_run_id, replace: true, now: input.now });
  if ("ok" in done && !done.ok) return done;
  const statements = statementsFor(db, q.sme_question_id);
  return { ok: true, statements, message: `Signet made ${statements.length} statement${statements.length === 1 ? "" : "s"} from the draft.` };
}

export const NO_DRAFT = "Write a draft answer first. Then Signet can make statements for the expert to check.";

/**
 * A writer sets the question's statements: each kept one by its id (its words changed or not), new
 * ones without an id, and any left out removed. At most six, each 3 to 300 characters.
 */
export function setStatements(
  db: Db,
  input: { rfp_id: string; sme_question_id: string; statements: ReadonlyArray<{ id?: string | null; text: string }>; actor_id: string; now?: Date },
): { ok: true; statements: ShownStatement[]; message: string } | Refused {
  const q = statementQuestion(db, input.rfp_id, input.sme_question_id);
  if ("ok" in q) return q;
  const done = putStatements(db, q, input.statements, { actor_id: input.actor_id, replace: false, now: input.now });
  if ("ok" in done && !done.ok) return done;
  const statements = statementsFor(db, q.sme_question_id);
  return { ok: true, statements, message: statements.length ? `Saved ${statements.length} statement${statements.length === 1 ? "" : "s"}.` : "Removed the statements." };
}

/** Checks a writer's list before anything is written; null when it may be saved. */
export function statementListProblem(db: Db, sme_question_id: string, list: ReadonlyArray<{ id?: string | null; text: string }>): string | null {
  if (list.length > STATEMENT_LIMIT) return `A question takes at most ${STATEMENT_LIMIT} statements.`;
  const ids = new Set(active(db, sme_question_id).map((r) => r.statement_id));
  for (const [i, s] of list.entries()) {
    const t = s.text.trim();
    if (t.length < 3) return `Write statement ${i + 1}, or remove it.`;
    if (t.length > TEXT_MAX) return `Statement ${i + 1} is too long. Keep it to one short sentence.`;
    if (s.id && !ids.has(s.id)) return "A statement in the list is not on this question. Open the question again.";
  }
  return null;
}

function putStatements(
  db: Db,
  q: QuestionRow,
  list: ReadonlyArray<{ id?: string | null; text: string; source?: string }>,
  opts: { actor_id: string; ai_run_id?: string; replace: boolean; now?: Date },
): { ok: true } | Refused {
  const problem = opts.replace ? null : statementListProblem(db, q.sme_question_id, list);
  if (problem) return { ok: false, message: problem };
  const at = (opts.now ?? new Date()).toISOString();
  return db.transaction((tx) => {
    const before = active(tx, q.sme_question_id);
    const byId = new Map(before.map((r) => [r.statement_id, r]));
    const keep = new Set(opts.replace ? [] : list.map((s) => s.id).filter((x): x is string => !!x));
    const gone = before.filter((r) => !keep.has(r.statement_id));
    if (gone.length) tx.update(expert_statements).set({ removed_at: at }).where(inArray(expert_statements.statement_id, gone.map((r) => r.statement_id))).run();
    for (const [i, s] of list.entries()) {
      const text = s.text.trim();
      const was = !opts.replace && s.id ? byId.get(s.id) : undefined;
      if (was) {
        const changed = was.text !== text;
        tx.update(expert_statements)
          .set({ position: i, ...(changed ? { text, edited: true, set_by: opts.actor_id } : {}) })
          .where(eq(expert_statements.statement_id, was.statement_id))
          .run();
      } else {
        tx.insert(expert_statements)
          .values({ rfp_id: q.rfp_id, sme_question_id: q.sme_question_id, position: i, text, source: s.source ?? null, set_by: opts.actor_id, ai_run_id: opts.ai_run_id ?? null, created_at: at })
          .run();
      }
    }
    recordEvent(tx, {
      correlation_id: `sme-statements-${q.sme_question_id}`,
      rfp_id: q.rfp_id,
      event_type: "sme_question.statements_set",
      actor_type: "user",
      actor_id: opts.actor_id,
      related_object_type: "sme_question",
      related_object_id: q.sme_question_id,
      previous_state: q.status,
      new_state: q.status,
      metadata: { count: list.length, removed: gone.length, made_by_signet: !!opts.ai_run_id, ...(opts.ai_run_id ? { ai_run_id: opts.ai_run_id } : {}) },
    });
    return { ok: true as const };
  });
}

/**
 * The expert's choices, checked against the question's statements on the server and recorded under
 * the person the link is for, inside the send's own transaction. Unchosen statements stay unchecked.
 */
export function choicesProblem(db: Db | Tx, sme_question_id: string, choices: ReadonlyArray<StatementChoice>): string | null {
  const texts = new Map(active(db, sme_question_id).map((r) => [r.statement_id, r.text]));
  const seen = new Set<string>();
  for (const c of choices) {
    // A writer may edit a statement after the link went out; a choice counts only for the words the expert saw.
    if (texts.get(c.statement_id) !== c.text || seen.has(c.statement_id)) return "These statements changed. Open the question again.";
    seen.add(c.statement_id);
    if (c.answer === "change" && !c.correction?.trim()) return "Write what is right for each statement you change.";
  }
  return null;
}

export function answerStatements(
  tx: Db | Tx,
  input: { question: QuestionRow; person_id: string; review_id: string | null; choices: ReadonlyArray<StatementChoice>; now: Date },
): Array<{ text: string; answer: ExpertStatement["answer"] }> {
  const rows = active(tx, input.question.sme_question_id);
  const by = new Map(input.choices.map((c) => [c.statement_id, c]));
  const at = input.now.toISOString();
  for (const c of input.choices) {
    tx.insert(expert_statement_answers)
      .values({ statement_id: c.statement_id, answer: c.answer, correction: c.answer === "change" ? c.correction?.trim() || null : null, person_id: input.person_id, review_id: input.review_id, answered_at: at })
      .run();
  }
  const count = (a: StatementChoice["answer"]) => input.choices.filter((c) => c.answer === a).length;
  recordEvent(tx, {
    correlation_id: `sme-statements-${input.question.sme_question_id}`,
    rfp_id: input.question.rfp_id,
    event_type: "sme_question.statements_answered",
    actor_type: "user",
    actor_id: input.person_id,
    related_object_type: "sme_question",
    related_object_id: input.question.sme_question_id,
    previous_state: null,
    new_state: null,
    metadata: { yes: count("yes"), no: count("no"), change: count("change"), not_checked: rows.length - input.choices.length },
  });
  return rows.map((r) => {
    const c = by.get(r.statement_id);
    return { text: r.text, answer: c ? { answer: c.answer, correction: c.answer === "change" ? c.correction?.trim() || null : null } : null };
  });
}

/** What Expert questions shows for one question; null where statements do not apply (a gate, a document sent whole, withdrawn). */
export function statementsView(db: Db, q: QuestionRow): { items: ShownStatement[]; can_make: boolean; draft: boolean; changeable: boolean } | null {
  if (q.expert_document_id || q.status === "withdrawn" || asksAboutGate(db, q)) return null;
  const items = statementsFor(db, q.sme_question_id);
  const changeable = CHANGEABLE.has(q.status) && !q.answer_text;
  if (!changeable && !items.length) return null;
  return { items, can_make: changeable && BEFORE_SENT.has(q.status), draft: changeable ? !!draftFor(db, q) : false, changeable };
}
