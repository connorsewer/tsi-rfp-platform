import { randomUUID } from "node:crypto";
import { removedFiles } from "@/lib/domain/package-files";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { advisory, readNoul } from "@/lib/ai-gateway/judge-read";
import { policy } from "@/config/policy";
import { addendumAnswerReaderTask } from "@/lib/ai-gateway/tasks/addendum-answer-reader";
import { emit } from "@/lib/decide/context";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { buyer_questions, package_items, requirements, workflow_events } from "@/lib/domain/schema";
import { buildDocumentContext, contextWindows } from "@/lib/extract/context";
import { sameKey } from "@/lib/extract/requirements";
import { labelFixer } from "@/lib/rfp/source-label";
import { askBuyer, recordBuyerAnswer } from "./buyer-questions";

/**
 * D-130 follow-on. A Q&A addendum prints the buyer's answers to bidders'
 * questions, TSI's among them. D-130 reads an addendum for the questions it adds; this reads it
 * for the answers it gives. Each one waits on The RFP › Q&A as a suggestion with its passage:
 * an answer to a question TSI logged is recorded against that question, and an answer to a
 * question someone else asked joins the log as answered. A person records it (their wording if
 * they change it) or drops it. Nothing is recorded on its own, and like the D-120 suggestions
 * the list is read from the record, so it needs no table.
 */

export const READ_EVENT = "package_item.addendum_answers_read";

/**
 * The model says which logged question an answer is for, and nothing checked
 * it; a wrong link records the buyer's answer against the wrong question. Jev reads each link.
 * Checked live on 8 pairs before building: answers to TSI's own question (reworded) 0.74 to
 * 0.97, answers to a nearby question (total value for volume, meetings in person for on-site)
 * 0.09 to 0.39. The dedupe question used for reworded RFP questions read a reworded match 0.20,
 * so this one sees the buyer's answer too.
 */
const ANSWERS_LOGGED_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "answers_logged",
  question: "Does the buyer's answer in this addendum answer the question TSI asked, even if the addendum words the question differently?",
};
const DROP_EVENT = "buyer_question.addendum_answer_dropped";

/** Worth a read only when the file talks about questions and answers at all. */
const QA_HINT = /\b(questions?|answers?|clarifications?|responses? to (?:bidder|vendor|proponent)|Q\s*\d+\s*[:.)]|A\s*\d*\s*[:.)]\s)/i;

export interface AddendumAnswer {
  key: string;
  package_item_id: string;
  file: string;
  /** Where in the file: a page number or a row, as the file's chunks name it. */
  locator: string | null;
  question: string;
  answer: string;
  /** Words copied from the answer, checked against the file. */
  quote: string;
  /** The logged question it answers, when TSI asked it. */
  buyer_question_id: string | null;
  /** The RFP question it is about, when the addendum names one on this RFP. */
  requirement_id: string | null;
  label: string | null;
}

export interface OpenAddendumAnswer extends AddendumAnswer {
  /** A drafted answer to its RFP question exists, so recording can send that draft back. */
  drafted: boolean;
  /** TSI's own wording of the question it answers, which the addendum may print differently. */
  logged_question: string | null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

/** The questions still waiting on the buyer, as the model sees them. */
function openLogged(db: Db, rfp_id: string) {
  const fix = labelFixer(db, rfp_id);
  const qs = db
    .select({ id: buyer_questions.buyer_question_id, text: buyer_questions.question_text, requirement_id: buyer_questions.requirement_id })
    .from(buyer_questions)
    .where(and(eq(buyer_questions.rfp_id, rfp_id), inArray(buyer_questions.status, ["draft", "sent"])))
    .all();
  const reqIds = qs.map((q) => q.requirement_id).filter((x): x is string => !!x);
  const labels = new Map(
    (reqIds.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label }).from(requirements).where(inArray(requirements.requirement_id, reqIds)).all() : []).map((r) => [r.id, fix(r.label)] as const),
  );
  return qs.map((q, i) => ({ ref: `Q${i + 1}`, buyer_question_id: q.id, about: q.requirement_id ? (labels.get(q.requirement_id) ?? null) : null, question: q.text.slice(0, 600) }));
}

const hasRead = (db: Db, package_item_id: string) =>
  !!db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, READ_EVENT), eq(workflow_events.related_object_id, package_item_id))).get();

/**
 * Reads each addendum not read yet for the buyer's answers (one fast call per window) and
 * stores them, checked against the file, as one event per addendum. Returns how many it read.
 */
export async function readAddendumAnswers(
  db: Db,
  gateway: Pick<AiGateway, "generate" | "judge">,
  rfp_id: string,
  package_item_ids: string[],
  correlation_id: string,
  /** `again`: a person asked for this file's read (Read this file), so a read already on file doesn't stop it. */
  opts: { again?: boolean } = {},
): Promise<number> {
  let read = 0;
  for (const package_item_id of package_item_ids) {
    if (!opts.again && hasRead(db, package_item_id)) continue;
    const item = buildDocumentContext(db, rfp_id, { package_item_ids: [package_item_id] }).items[0];
    if (!item || !QA_HINT.test(item.pieces.join("\n"))) continue;
    const logged = openLogged(db, rfp_id);
    const byRef = new Map(logged.map((q) => [q.ref, q.buyer_question_id]));
    const fix = labelFixer(db, rfp_id);
    const reqByLabel = new Map(
      db
        .select({ id: requirements.requirement_id, label: requirements.source_label })
        .from(requirements)
        .where(eq(requirements.rfp_id, rfp_id))
        .all()
        .flatMap((r) => (r.label ? [[r.label.trim().toLowerCase(), r] as const, [fix(r.label)!.trim().toLowerCase(), r] as const] : [])),
    );
    // Read again: an answer found before keeps its key, so one a person dropped or recorded stays handled.
    const before = opts.again ? previousKeys(db, package_item_id) : new Map<string, string>();
    const answers: AddendumAnswer[] = [];
    const claimed = new Set<string>();
    const seen = new Set<string>();
    const ai_run_ids: string[] = [];
    let failed = false;
    for (const window of contextWindows(item)) {
      const run = await gateway.generate(
        addendumAnswerReaderTask,
        { file: item.display_name, logged: logged.map((q) => ({ id: q.ref, about: q.about, question: q.question })), document: window.untrusted },
        { rfp_id, correlation_id },
      );
      ai_run_ids.push(run.ai_run_id);
      if (run.output.status !== "ok" || !run.output.result) {
        failed = true;
        continue;
      }
      const text = norm(window.untrusted.text);
      const locators = new Set(window.locators.map((l) => l.locator_value));
      for (const a of run.output.result.answers) {
        const question = a.question.trim();
        const answer = a.answer.trim();
        const quote = a.quote.trim();
        // The quote is how a person finds it in the file; one that isn't there means the answer isn't either.
        if (!question || !answer || !quote || !text.includes(norm(quote))) continue;
        const k = sameKey(question);
        if (seen.has(k)) continue; // the windows overlap
        seen.add(k);
        let buyer_question_id = a.answers_logged ? (byRef.get(a.answers_logged.trim()) ?? null) : null;
        if (buyer_question_id && claimed.has(buyer_question_id)) buyer_question_id = null;
        if (buyer_question_id) claimed.add(buyer_question_id);
        const req = a.about ? reqByLabel.get(a.about.trim().toLowerCase()) : undefined;
        answers.push({
          key: before.get(k) ?? randomUUID(),
          package_item_id,
          file: item.display_name,
          locator: a.locator && locators.has(a.locator.trim()) ? a.locator.trim() : null,
          question,
          answer,
          quote,
          buyer_question_id,
          requirement_id: req?.id ?? null,
          label: req ? fix(req.label) : null,
        });
      }
    }
    // A read that failed outright is tried again with the next inventory; a partial one stands.
    if (failed && !answers.length) continue;
    const loggedText = new Map(logged.map((q) => [q.buyer_question_id, q.question]));
    for (const a of answers) {
      if (!a.buyer_question_id) continue;
      const r = await advisory(() =>
        gateway.judge({ tsi_question: loggedText.get(a.buyer_question_id!) ?? "", addendum_question: a.question, addendum_answer: a.answer.slice(0, 1_200) }, [ANSWERS_LOGGED_QUESTION], { rfp_id, correlation_id, cache: true, feature: "addendum_answer" }),
      );
      const p = r ? readNoul(r, ANSWERS_LOGGED_QUESTION.id) : null;
      // Unread, the model's link stands: a person records every answer either way.
      if (p !== null && p < policy.drafting.addendum_answer_accept.value) a.buyer_question_id = null;
    }
    emit(db, {
      rfp_id,
      correlation_id,
      event_type: READ_EVENT,
      actor_type: "system",
      actor_id: "rfp.readAddendumAnswers",
      related_object_type: "package_item",
      related_object_id: package_item_id,
      reason: answers.length ? `${answers.length} ${answers.length === 1 ? "answer" : "answers"} found` : "No answers found",
      metadata: { answers, ai_run_ids },
    });
    read++;
  }
  return read;
}

/** The questions of the latest read of one addendum, by their same-key, with the key each answer was given. */
function previousKeys(db: Db, package_item_id: string): Map<string, string> {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, READ_EVENT), eq(workflow_events.related_object_id, package_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const answers = (ev?.metadata as { answers?: AddendumAnswer[] } | undefined)?.answers ?? [];
  return new Map(answers.map((a) => [sameKey(a.question), a.key] as const));
}

/** The answers the addenda give that nobody has recorded or dropped, newest file first. */
export function openAddendumAnswers(db: Db, rfp_id: string): OpenAddendumAnswer[] {
  const reads = db
    .select({ item: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, READ_EVENT)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const latest = new Map<string, AddendumAnswer[]>();
  // A file taken off the package (Undo of adding it) offers no answers.
  const removed = removedFiles(db, rfp_id);
  for (const r of reads) if (r.item && !removed.has(r.item) && !latest.has(r.item)) latest.set(r.item, ((r.metadata as { answers?: AddendumAnswer[] } | null)?.answers ?? []) as AddendumAnswer[]);
  const all = [...latest.values()].flat();
  if (!all.length) return [];
  // A drop Undo this turn took back reads as never made, so the answer is open again (WO-ask, slice A).
  const handled = db
    .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["buyer_question.answered", "buyer_question.drafted", DROP_EVENT])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const used = new Set(
    withoutReversed(handled)
      .map((e) => (e.metadata as { addendum_answer?: string } | null)?.addendum_answer)
      .filter((k): k is string => !!k),
  );
  const log = db
    .select({ id: buyer_questions.buyer_question_id, status: buyer_questions.status, text: buyer_questions.question_text, requirement_id: buyer_questions.requirement_id })
    .from(buyer_questions)
    .where(and(eq(buyer_questions.rfp_id, rfp_id), ne(buyer_questions.status, "withdrawn")))
    .all();
  const status = new Map(log.map((q) => [q.id, q] as const));
  const inLog = new Set(log.map((q) => sameKey(q.text)));
  const drafts = latestResponses(db, rfp_id);
  const drafted = (requirement_id: string | null) => {
    const d = requirement_id ? drafts.get(requirement_id) : undefined;
    return !!d && d.status !== "not_started" && d.status !== "needs_source";
  };
  return all.flatMap((a): OpenAddendumAnswer[] => {
    if (used.has(a.key)) return [];
    if (a.buyer_question_id) {
      // Someone recorded or dropped that question another way: the suggestion has nothing left to do.
      const q = status.get(a.buyer_question_id);
      if (!q || q.status === "answered") return [];
      return [{ ...a, drafted: drafted(q.requirement_id ?? a.requirement_id), logged_question: q.text }];
    }
    if (inLog.has(sameKey(a.question))) return [];
    return [{ ...a, drafted: drafted(a.requirement_id), logged_question: null }];
  });
}

type Result = { ok: true; message: string } | { ok: false; message: string };

/**
 * A person records an answer the addendum gives, in their wording if they changed it. One TSI
 * asked is answered in place; one another bidder asked joins the log already answered.
 */
export function recordAddendumAnswer(db: Db, input: { rfp_id: string; key: string; answer?: string; send_back?: boolean; actor_id: string }): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "Recording an answer needs a named person." };
  const a = openAddendumAnswers(db, input.rfp_id).find((x) => x.key === input.key);
  if (!a) return { ok: false, message: "That answer was already recorded or dropped. Reload to see where it stands." };
  if (!db.select({ id: package_items.package_item_id }).from(package_items).where(eq(package_items.package_item_id, a.package_item_id)).get())
    return { ok: false, message: "That addendum is no longer in the package." };
  const from = { key: a.key, locator: a.locator, quote: a.quote };
  const answer = input.answer?.trim() || a.answer;
  let id = a.buyer_question_id;
  if (!id) {
    const asked = askBuyer(db, { rfp_id: input.rfp_id, requirement_id: a.requirement_id, text: a.question, actor_id, addendum_answer: a.key });
    if (!asked.ok || !asked.id) return asked;
    id = asked.id;
  }
  const r = recordBuyerAnswer(db, { rfp_id: input.rfp_id, id, answer, package_item_id: a.package_item_id, send_back: input.send_back, actor_id, addendum_answer: from });
  if (!r.ok) return r;
  return { ok: true, message: r.message.replace(/^Answer recorded/, a.buyer_question_id ? "Answer recorded" : "Question and answer added to the log") };
}

/** A person drops an answer the addendum gives: not about this bid, or already in hand. It stays on the record. */
export function dropAddendumAnswer(db: Db, input: { rfp_id: string; key: string; actor_id: string }): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "Dropping an answer needs a named person." };
  const a = openAddendumAnswers(db, input.rfp_id).find((x) => x.key === input.key);
  if (!a) return { ok: false, message: "That answer was already recorded or dropped. Reload to see where it stands." };
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `addendum-answer-drop-${a.key}`,
    event_type: DROP_EVENT,
    actor_type: "user",
    actor_id,
    related_object_type: "package_item",
    related_object_id: a.package_item_id,
    metadata: { addendum_answer: a.key, question: a.question.slice(0, 280) },
  });
  return { ok: true, message: "Answer dropped." };
}
