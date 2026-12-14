import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { carriedFields } from "./field-values";
import { log } from "@/lib/log/logger";
import { policy } from "@/config/policy";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import type { Db } from "@/lib/domain/db";
import { currentResponse, nextVersionNumber, writeVersion, type ResponseItem } from "@/lib/domain/latest-version";
import { jobs, requirements, response_items, workflow_events } from "@/lib/domain/schema";
import { draftingRefusal, draftedCheck } from "@/lib/draft/draft";
import { turnPerson } from "@/lib/domain/charge";
import { recordEvent } from "@/lib/export/paths";
import { meaningOn, unit } from "@/lib/retrieve/embeddings";
import { plainText } from "@/lib/text/rich";
import { questionSimilarity, questionWords, wordSimilarity } from "./last-time";
import { listHold } from "@/lib/extract/list-gate";
import { otherFieldsOfOneQuestion } from "@/lib/extract/form-fields";

/**
 * D-124 (AI review item 10). The same question asked twice in one RFP, in other words: "Describe
 * your background check process" in 3.2 and "What is your process for screening staff?" in 7.1.
 * Extraction drops exact repeats; this links reworded ones, so the question is drafted once,
 * the other copies its answer, and a person hears when the two answers drift apart.
 *
 * Finding them: word overlap and meaning (the embeddings retrieval already uses) pick candidate
 * pairs, and the judge reads each pair: "do these ask for the same information, so one answer
 * serves both?" Meaning alone can't tell "training for new agents" from "training for existing
 * agents" (0.87 apart) while real rewordings sit at 0.66 to 0.88. Without a judge, only near
 * word-for-word repeats link. The links are kept per RFP in one `jobs` row, keyed by the
 * questions' text, so a page reads them without a call.
 *
 * Nothing raises trust: a copied answer is a new draft version of its own, checked and approved
 * like any other. "Not the same" unlinks a pair for good (`requirement.reworded_unlinked`).
 */

export const REWORDED_KIND = "reworded_questions";
/** With no judge's read, word overlap this high links on its own. */
const WORDS_ALONE = 0.75;
/** A pair is worth a judge's read from this much word overlap… */
const WORD_FLOOR = 0.34;
/** …or this much meaning, among each question's nearest few. */
const MEANING_FLOOR = 0.7;
const NEIGHBOURS = 3;
/** Judge reads per pass; the rest wait for the next one. */
const MAX_JUDGE = 60;
/** Two answers to one question "drift" when their words overlap less than this. */
const DRIFT_BELOW = 0.6;
/** A new version's history action when it copies the linked question's answer. */
export const COPIED_ACTION = "copied_from_same_question";

export interface QuestionText {
  requirement_id: string;
  ordinal: number;
  text: string;
  parent_requirement_id: string | null;
}

export interface Link {
  a: string;
  b: string;
  /** The judge's probability, or the word overlap when words alone linked it. */
  p: number;
  via: "judge" | "words";
}

interface Stored {
  hash: string;
  links: Link[];
  /** Every pair read so far, linked or not, by `pairKey`: a new question doesn't re-read the old pairs. */
  verdicts: Record<string, number>;
}

const textHash = (s: string) => createHash("sha1").update(s.trim().toLowerCase()).digest("hex").slice(0, 12);
/** A pair's key names both questions' words, so a corrected question is read again. */
const pairKey = (a: QuestionText, b: QuestionText) => [`${a.requirement_id}:${textHash(a.text)}`, `${b.requirement_id}:${textHash(b.text)}`].sort().join("|");
const setHash = (qs: QuestionText[]) =>
  createHash("sha1")
    .update(qs.map((q) => `${q.requirement_id}:${textHash(q.text)}`).sort().join(","))
    .digest("hex")
    .slice(0, 20);

export function questionsOf(db: Db, rfp_id: string): QuestionText[] {
  return db
    .select({ requirement_id: requirements.requirement_id, ordinal: requirements.ordinal, text: requirements.requirement_text, parent_requirement_id: requirements.parent_requirement_id })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
}

/**
 * Never "the same question": a question and the sub-question under it, and two fields of one form
 * question (PECO's "Please identify one individual… ⇥ Contact Person" and "… ⇥ Position Title").
 */
const neverSame = (a: QuestionText, b: QuestionText) =>
  a.parent_requirement_id === b.requirement_id ||
  b.parent_requirement_id === a.requirement_id ||
  otherFieldsOfOneQuestion(a.text, b.text);

function stored(db: Db, rfp_id: string): Stored | null {
  const row = db
    .select({ result: jobs.result })
    .from(jobs)
    .where(and(eq(jobs.kind, REWORDED_KIND), eq(jobs.rfp_id, rfp_id), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finished_at))
    .get();
  return (row?.result as Stored | undefined) ?? null;
}

function store(db: Db, rfp_id: string, record: Stored, message: string): void {
  const at = new Date().toISOString();
  db.transaction(() => {
    db.delete(jobs).where(and(eq(jobs.kind, REWORDED_KIND), eq(jobs.rfp_id, rfp_id))).run();
    // A finished row that holds the result, not work for the queue, so not `enqueue`.
    db.insert(jobs)
      .values({ kind: REWORDED_KIND, rfp_id, correlation_id: `reworded-${randomUUID()}`, status: "succeeded", progress: 1, progress_message: message, result: record, created_at: at, started_at: at, finished_at: at })
      .run();
  });
}

/** Pairs a person said are not the same question, by sorted requirement ids. */
function unlinked(db: Db, rfp_id: string): Set<string> {
  const out = new Set<string>();
  for (const e of db
    .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.reworded_unlinked")))
    .all()) {
    const other = (e.metadata as { other_requirement_id?: string } | null)?.other_requirement_id;
    if (e.id && other) out.add([e.id, other].sort().join("|"));
  }
  return out;
}

/**
 * The word links of the last few question sets, by everything they are worked out from (each question's id, parent
 * and words). Comparing every pair is the square of the questions: about 90 ms for a 750-question RFP, on every
 * Draft page, for links that change only when a question does. Every caller shares the held links, so each link is
 * frozen: a caller copies a link to change it.
 */
const heldWordLinks = new Map<string, readonly Link[]>();
const HELD_SETS = 32;

function wordLinksOf(qs: QuestionText[]): readonly Link[] {
  const key = createHash("sha1")
    .update(qs.map((q) => `${q.requirement_id}\u0000${q.parent_requirement_id ?? ""}\u0000${q.text}`).join("\u0001"))
    .digest("hex");
  const hit = heldWordLinks.get(key);
  if (hit) {
    // Most recently read last, so the oldest set goes first.
    heldWordLinks.delete(key);
    heldWordLinks.set(key, hit);
    return hit;
  }
  const links = Object.freeze(wordLinks(qs).map((l) => Object.freeze(l)));
  heldWordLinks.set(key, links);
  if (heldWordLinks.size > HELD_SETS) heldWordLinks.delete(heldWordLinks.keys().next().value!);
  return links;
}

/** Near word-for-word repeats: linked with no model at all. */
function wordLinks(qs: QuestionText[]): Link[] {
  const out: Link[] = [];
  const words = qs.map((q) => questionWords(q.text));
  for (let i = 0; i < qs.length; i++)
    for (let j = i + 1; j < qs.length; j++) {
      if (neverSame(qs[i], qs[j])) continue;
      const s = wordSimilarity(words[i], words[j]);
      if (s >= WORDS_ALONE) out.push({ a: qs[i].requirement_id, b: qs[j].requirement_id, p: Math.round(s * 1000) / 1000, via: "words" });
    }
  return out;
}

export interface SameQuestion {
  /** The question answered first: the earliest in the RFP. */
  primary_id: string;
  /** Every other question in the group, earliest first. */
  others: string[];
}

/**
 * The linked groups in one RFP, by requirement id: each question in a group maps to the group.
 * Read from the stored links when they match the questions as they are now; the word-for-word
 * repeats always count. No model call.
 */
export function sameQuestions(db: Db, rfp_id: string): Map<string, SameQuestion> {
  const qs = questionsOf(db, rfp_id);
  const byId = new Map(qs.map((q) => [q.requirement_id, q] as const));
  const rec = stored(db, rfp_id);
  const current = (l: Link) => {
    const a = byId.get(l.a);
    const b = byId.get(l.b);
    return !!a && !!b && !neverSame(a, b) && (rec?.hash === setHash(qs) || rec?.verdicts[pairKey(a, b)] !== undefined);
  };
  const cut = unlinked(db, rfp_id);
  const links = [...(rec?.links ?? []).filter(current), ...wordLinksOf(qs)].filter((l) => !cut.has([l.a, l.b].sort().join("|")));

  const root = new Map<string, string>();
  const find = (x: string): string => {
    const r = root.get(x) ?? x;
    if (r === x) return x;
    const top = find(r);
    root.set(x, top);
    return top;
  };
  for (const l of links) {
    const [ra, rb] = [find(l.a), find(l.b)];
    if (ra !== rb) root.set(ra, rb);
  }
  const linked = new Set(links.flatMap((l) => [l.a, l.b]));
  const groups = new Map<string, QuestionText[]>();
  for (const q of qs) {
    if (!linked.has(q.requirement_id)) continue;
    const top = find(q.requirement_id);
    groups.set(top, [...(groups.get(top) ?? []), q]);
  }
  const out = new Map<string, SameQuestion>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const [primary, ...rest] = g.sort((x, y) => x.ordinal - y.ordinal);
    const group = { primary_id: primary.requirement_id, others: rest.map((q) => q.requirement_id) };
    for (const q of g) out.set(q.requirement_id, group);
  }
  return out;
}

function sameAsk(): JudgeQuestion {
  return {
    kind: "noul",
    id: "same_ask",
    question:
      "Both questions come from the same RFP. Do question A and question B ask the vendor for the same information, so that one answer fully serves both? Answer no when they differ in who or what they cover (for example new staff and existing staff, or employees and subcontractors), or when one asks for something the other does not.",
  };
}

export interface LinkReport {
  questions: number;
  candidates: number;
  judged: number;
  links: number;
  /** Set when the pass stopped short: no judge, or the cap. */
  stopped: string | null;
}

const cosine = (a: Float32Array, b: Float32Array) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
};

/**
 * Finds the reworded pairs in one RFP and stores them. Reads only pairs it hasn't read before,
 * so a pass after a question is added costs a few calls. Nothing happens when the questions
 * haven't changed since the last pass.
 */
export async function linkReworded(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<LinkReport> {
  const qs = questionsOf(db, rfp_id);
  const hash = setHash(qs);
  const rec = stored(db, rfp_id);
  const report: LinkReport = { questions: qs.length, candidates: 0, judged: 0, links: rec?.links.length ?? 0, stopped: null };
  if (rec?.hash === hash || qs.length < 2) return report;

  const verdicts: Record<string, number> = { ...(rec?.verdicts ?? {}) };
  const candidates = new Map<string, [QuestionText, QuestionText]>();
  const add = (a: QuestionText, b: QuestionText) => {
    if (a.requirement_id === b.requirement_id || neverSame(a, b)) return;
    const [x, y] = a.ordinal <= b.ordinal ? [a, b] : [b, a];
    candidates.set(pairKey(x, y), [x, y]);
  };
  const words = qs.map((q) => questionWords(q.text));
  for (let i = 0; i < qs.length; i++) for (let j = i + 1; j < qs.length; j++) if (wordSimilarity(words[i], words[j]) >= WORD_FLOOR) add(qs[i], qs[j]);
  if (gateway.embed && meaningOn()) {
    try {
      const vectors = (await gateway.embed(qs.map((q) => q.text.slice(0, 2_000)), { rfp_id, correlation_id })).map(unit);
      qs.forEach((q, i) => {
        const near = qs
          .map((other, j) => ({ other, s: i === j ? -1 : cosine(vectors[i], vectors[j]) }))
          .filter((n) => n.s >= MEANING_FLOOR)
          .sort((x, y) => y.s - x.s)
          .slice(0, NEIGHBOURS);
        for (const n of near) add(q, n.other);
      });
    } catch (err) {
      log.warn("reworded", "meaning skipped", { err });
    }
  }
  report.candidates = candidates.size;

  const question = sameAsk();
  const unread = [...candidates].filter(([key]) => verdicts[key] === undefined);
  // A read from the stand-in (no Jev key) links for this pass but isn't kept, so it
  // can't outlive the key being added.
  const estimated: Record<string, number> = {};
  for (const [key, [a, b]] of unread) {
    if (report.judged >= MAX_JUDGE) {
      report.stopped = "cap";
      break;
    }
    try {
      const r = await gateway.judge({ question_a: plainText(a.text).slice(0, 1_200), question_b: plainText(b.text).slice(0, 1_200) }, [question], { rfp_id, correlation_id, cache: true, feature: "reworded" });
      const p = readNoul(r, question.id);
      if (p === null) throw new Error("The judge returned no probability.");
      (r.calibrated ? verdicts : estimated)[key] = Math.round(p * 1000) / 1000;
      report.judged++;
    } catch (err) {
      report.stopped = `no judge: ${err instanceof Error ? err.message : String(err)}`;
      break;
    }
  }

  const links: Link[] = [...candidates]
    .filter(([key]) => (verdicts[key] ?? estimated[key] ?? 0) >= policy.drafting.reworded_accept.value)
    .map(([key, [a, b]]) => ({ a: a.requirement_id, b: b.requirement_id, p: verdicts[key] ?? estimated[key], via: "judge" as const }));
  report.links = links.length;
  // A pass cut short keeps its reads but is not the answer for these questions: the next one goes on.
  store(db, rfp_id, { hash: report.stopped ? `partial:${hash}` : hash, links, verdicts }, `${links.length} reworded ${links.length === 1 ? "pair" : "pairs"}`);
  return report;
}

const running = new Set<string>();
/** When a pass last stopped short, per RFP: the next waits a while rather than retrying on every page. */
const stoppedAt = new Map<string, number>();
const RETRY_AFTER_MS = 10 * 60_000;

/** Starts one pass for this RFP in the background when its questions changed since the last. */
export function maybeLinkReworded(db: Db, gateway: AiGateway, rfp_id: string): void {
  if (process.env.VITEST || running.has(rfp_id) || Date.now() - (stoppedAt.get(rfp_id) ?? 0) < RETRY_AFTER_MS) return;
  const qs = questionsOf(db, rfp_id);
  if (qs.length < 2 || stored(db, rfp_id)?.hash === setHash(qs)) return;
  running.add(rfp_id);
  linkReworded(db, gateway, rfp_id, `reworded-${rfp_id}-${Date.now()}`)
    .then((r) => {
      // Stopping at the cap is the budget working; a judge that never answers is a failure.
      const noJudge = r.stopped?.startsWith("no judge") ?? false;
      if (noJudge) backgroundRunFailed(db, "reworded", r.stopped);
      else backgroundRunWorked(db, "reworded");
      if (!r.stopped) return stoppedAt.delete(rfp_id);
      stoppedAt.set(rfp_id, Date.now());
      log.warn("reworded", "stopped early", { rfp_id, judged: r.judged, candidates: r.candidates, stopped: r.stopped });
    })
    .catch((err) => {
      stoppedAt.set(rfp_id, Date.now());
      log.error("reworded", "stopped", { rfp_id, err });
      backgroundRunFailed(db, "reworded", err);
    })
    .finally(() => running.delete(rfp_id));
}

export interface SameQuestionNote {
  /** The linked questions, earliest first, this one left out. */
  others: string[];
  /** The question whose answer this one starts from, when this isn't the first. */
  primary_id: string | null;
  /** The other question's answer, when it has one: what "Use its answer" copies. */
  source: { requirement_id: string; response_item_id: string; version: number } | null;
  /** Both have answers and their words differ: read them side by side. */
  drift: boolean;
  /** This answer is a copy and the question it came from has a newer answer since. */
  behind: boolean;
}

const bodyOf = (r: ResponseItem | undefined) => plainText(r?.response_text ?? "").trim();
/** The answer this version copied, when it is a copy. */
const copiedFrom = (r: ResponseItem | undefined) => {
  const h = r?.change_history.at(-1) as { action?: string; from_response_item_id?: string } | undefined;
  return h?.action === COPIED_ACTION ? (h.from_response_item_id ?? null) : null;
};

/** What the Write page says about one question's linked twin. Null when it has none. */
export function sameQuestionNote(db: Db, rfp_id: string, requirement_id: string, groups = sameQuestions(db, rfp_id)): SameQuestionNote | null {
  const g = groups.get(requirement_id);
  if (!g) return null;
  const others = [g.primary_id, ...g.others].filter((id) => id !== requirement_id);
  const mine = currentResponse(db, requirement_id);
  const isPrimary = g.primary_id === requirement_id;
  // A later question copies from the first; the first reads against the others.
  const primary = isPrimary ? undefined : currentResponse(db, g.primary_id);
  const source = primary ? { requirement_id: g.primary_id, response_item_id: primary.response_item_id, version: primary.version } : null;
  const theirs = isPrimary ? others.map((id) => currentResponse(db, id)).filter((r): r is ResponseItem => !!r) : primary ? [primary] : [];
  const drift = !!mine && theirs.some((t) => bodyOf(t) !== bodyOf(mine) && questionSimilarity(bodyOf(t), bodyOf(mine)) < DRIFT_BELOW);
  const from = copiedFrom(mine);
  const behind = !!primary && !!from && from !== primary.response_item_id && bodyOf(primary) !== bodyOf(mine);
  return { others, primary_id: isPrimary ? null : g.primary_id, source, drift, behind };
}

/**
 * The later question's answer, before it is drafted: the first question's latest answer when it
 * has one. The drafting run copies it instead of drafting again.
 */
export function sameAnswerSource(db: Db, rfp_id: string, requirement_id: string, groups = sameQuestions(db, rfp_id)): ResponseItem | null {
  const g = groups.get(requirement_id);
  if (!g || g.primary_id === requirement_id) return null;
  return currentResponse(db, g.primary_id) ?? null;
}

export interface CopyResult {
  ok: boolean;
  message: string;
  response_item?: ResponseItem;
}

/**
 * Writes the question's next version from its linked question's latest answer. The copy is a
 * draft of its own: its checks run again and it is approved on its own record.
 */
export function copySameAnswer(
  db: Db,
  input: { rfp_id: string; requirement_id: string; actor_id: string; actor_type?: "user" | "system"; correlation_id?: string; open?: number },
  now: Date = new Date(),
): CopyResult {
  const refusal = draftingRefusal(db, input.rfp_id, now) ?? listHold(db, input.rfp_id, input.requirement_id);
  if (refusal) return { ok: false, message: refusal };
  const g = sameQuestions(db, input.rfp_id).get(input.requirement_id);
  const from = sameAnswerSource(db, input.rfp_id, input.requirement_id);
  if (!g || !from) return { ok: false, message: "The linked question has no answer to use yet." };
  const previous = currentResponse(db, input.requirement_id);
  if (input.open !== undefined && previous && previous.version !== input.open) return { ok: false, message: `Version ${previous.version} was saved after the one you have open. Reload to see it, then try again.` };
  if (previous && bodyOf(previous) === bodyOf(from)) return { ok: false, message: "This answer already says the same." };
  const at = now.toISOString();
  const written = writeVersion(db, { requirement_id: input.requirement_id, open: previous?.version }, () => {
    const row = db
      .insert(response_items)
      .values({
        rfp_id: input.rfp_id,
        requirement_id: input.requirement_id,
        version: nextVersionNumber(db, input, previous?.version),
        response_text: from.response_text,
        // D-563: the linked question's words, and this question's own cells beside them, as a person left them.
        ...carriedFields(previous),
        status: from.status === "needs_source" ? "needs_source" : "drafted",
        source_content_item_ids: from.source_content_item_ids,
        source_reference_ids: from.source_reference_ids,
        claims: from.claims,
        confidence_profile: from.confidence_profile,
        unsupported_inferences: from.unsupported_inferences,
        required_domain_reviews: from.required_domain_reviews,
        retrieval_snapshot_id: from.retrieval_snapshot_id,
        // D-615 (AGENTS.md rule 4): the copied words, claims and open questions came from this run.
        ai_run_id: from.ai_run_id,
        edited_by: input.actor_type === "system" ? null : input.actor_id,
        edited_at: at,
        // The history names the answer it copied, so the page can tell when that one moves on.
        change_history: [{ at, actor_id: input.actor_id, action: COPIED_ACTION, from_version: from.version, from_requirement_id: g.primary_id, from_response_item_id: from.response_item_id } as ResponseItem["change_history"][number]],
      })
      .returning()
      .get();
    // Copied by Draft all in an Ask turn, the copy is the person's, with what Undo this turn checks before withdrawing it.
    const by = turnPerson();
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "response_item.drafted",
      actor_type: by ? "user" : (input.actor_type ?? "user"),
      actor_id: by ?? input.actor_id,
      correlation_id: input.correlation_id ?? `same-question-${input.requirement_id}-${now.getTime()}`,
      new_state: row.status,
      related_object_type: "response_item",
      related_object_id: row.response_item_id,
      metadata: {
        requirement_id: input.requirement_id,
        version: row.version,
        source: "same_question",
        from_requirement_id: g.primary_id,
        from_response_item_id: from.response_item_id,
        from_version: from.version,
        ...draftedCheck(db, input.requirement_id, from.response_text),
      },
    });
    db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, input.requirement_id)).run();
    return row;
  });
  if (!written.ok) return { ok: false, message: written.error };
  return { ok: true, message: `Version ${written.value.version} uses the same answer. Its checks run again, and it is approved separately.`, response_item: written.value };
}

/** "Not the same": takes the question out of its group for good. The others stay linked. */
export function unlinkSameQuestion(db: Db, input: { rfp_id: string; requirement_id: string; actor_id: string }): { ok: boolean; message: string } {
  if (!input.actor_id) return { ok: false, message: "A named person has to decide this." };
  const g = sameQuestions(db, input.rfp_id).get(input.requirement_id);
  if (!g) return { ok: false, message: "This question is not linked to another." };
  const correlation_id = `reworded-unlink-${input.requirement_id}-${Date.now()}`;
  for (const other of [g.primary_id, ...g.others].filter((id) => id !== input.requirement_id)) {
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "requirement.reworded_unlinked",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: input.requirement_id,
      metadata: { other_requirement_id: other },
    });
  }
  return { ok: true, message: "Unlinked. Each question keeps its own answer." };
}
