import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { policy_values } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-113 (audit AE-5, gap 13). The kick-off questions every plan asks. The template's thirteen
 * are the default; a super admin changes the list on the Plan page, and the list is kept as one
 * `policy_values` row (no migration). Each question has an id that never changes, so a rename
 * keeps its answers, and answers are recorded by id with the question's words beside them
 * (kickoff.ts), so no edit to the list moves an answer onto another question.
 */

export interface KickoffQuestion {
  id: string;
  text: string;
}

/** The template's kick-off questions, verbatim in order. Not model output. */
export const DEFAULT_KICKOFF_QUESTIONS: readonly KickoffQuestion[] = [
  { id: "services", text: "Describe the services we are bidding on." },
  { id: "incumbent", text: "Are we an incumbent or is this new business?" },
  { id: "problem", text: "What problem are we solving?" },
  { id: "solution", text: "What is our solution?" },
  { id: "pain_points", text: "What are the client's pain points?" },
  { id: "competitors", text: "Who are our competitors?" },
  { id: "positioning", text: "How will we position ourselves to differentiate us from our competitors?" },
  { id: "verbiage", text: "Is there any specific verbiage or images to use with this client?" },
  { id: "themes", text: "What key themes should our response include?" },
  { id: "evaluation", text: "Does the RFx include evaluation criteria?" },
  { id: "references", text: "Are references required?" },
  { id: "nda", text: "Is an NDA required?" },
  { id: "pricing_legal", text: "Has the RFx been submitted to the pricing committee and legal?" },
];

/** Where the list is kept: a path /policy never lists, since it isn't a value in policy.ts. */
export const KICKOFF_QUESTIONS_PATH = "lists.kickoff_questions";
export const MAX_KICKOFF_QUESTIONS = 30;
export const MAX_QUESTION_CHARS = 300;

const isQuestion = (v: unknown): v is KickoffQuestion =>
  !!v && typeof v === "object" && typeof (v as KickoffQuestion).id === "string" && typeof (v as KickoffQuestion).text === "string";

/** The questions asked now, in order: the saved list, else the template's. */
export function kickoffQuestions(db: Db): KickoffQuestion[] {
  const row = db.select().from(policy_values).where(eq(policy_values.path, KICKOFF_QUESTIONS_PATH)).get();
  const saved = row?.value_json;
  if (Array.isArray(saved) && saved.length && saved.every(isQuestion)) return saved.map((q) => ({ id: q.id, text: q.text }));
  return DEFAULT_KICKOFF_QUESTIONS.map((q) => ({ ...q }));
}

export type QuestionsResult = { ok: true; changed: boolean; questions: KickoffQuestion[]; summary: string } | { ok: false; error: string };

/** What saving a list would do, before anything is saved: the list as it would stand, and what moved. */
export type QuestionsPlan =
  | { ok: true; before: KickoffQuestion[]; next: KickoffQuestion[]; added: KickoffQuestion[]; renamed: { id: string; from: string; to: string }[]; removed: KickoffQuestion[]; reordered: boolean; changed: boolean; summary: string }
  | { ok: false; error: string };

/**
 * A super admin saves the list: questions kept by id (renamed or not), new ones with `id: null`,
 * in the order given. One `kickoff.questions_changed` event with what was added, renamed,
 * removed and whether the order moved. Answers already recorded keep their own question's words.
 */
export function setKickoffQuestions(db: Db, input: { questions: { id: string | null; text: string }[]; actor_id: string }, now = new Date()): QuestionsResult {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to change the kick-off questions." };
  const plan = planQuestions(db, input.questions);
  if (!plan.ok) return plan;
  const { before, next, added, renamed, removed, reordered } = plan;
  if (!plan.changed) return { ok: true, changed: false, questions: before, summary: plan.summary };
  const said = plan.summary;

  const isDefault = JSON.stringify(next) === JSON.stringify(DEFAULT_KICKOFF_QUESTIONS);
  const row = { path: KICKOFF_QUESTIONS_PATH, value_json: next, approved_by: actor_id, approved_at: now.toISOString(), note: null };
  if (isDefault) db.delete(policy_values).where(eq(policy_values.path, KICKOFF_QUESTIONS_PATH)).run();
  else db.insert(policy_values).values(row).onConflictDoUpdate({ target: policy_values.path, set: row }).run();

  recordEvent(db, {
    correlation_id: `kickoff-questions-${now.getTime()}`,
    rfp_id: null,
    event_type: "kickoff.questions_changed",
    actor_type: "user",
    actor_id,
    previous_state: JSON.stringify(before.map((q) => q.text)),
    new_state: JSON.stringify(next.map((q) => q.text)),
    reason: said,
    related_object_type: "kickoff_questions",
    related_object_id: KICKOFF_QUESTIONS_PATH,
    metadata: { added, renamed, removed, reordered, questions: next },
  });
  return { ok: true, changed: true, questions: next, summary: said };
}

/** The list a save would leave, checked, and what it adds, renames, removes and reorders. Saves nothing: a card reads it too (WO-ask step 2). */
export function planQuestions(db: Db, questions: readonly { id: string | null; text: string }[]): QuestionsPlan {
  const before = kickoffQuestions(db);
  const known = new Map(before.map((q) => [q.id, q] as const));

  const next: KickoffQuestion[] = [];
  const seenText = new Set<string>();
  for (const q of questions) {
    const text = q.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (text.length > MAX_QUESTION_CHARS) return { ok: false, error: `Keep each question under ${MAX_QUESTION_CHARS} characters.` };
    const folded = text.toLowerCase();
    if (seenText.has(folded)) return { ok: false, error: `"${text}" is on the list twice.` };
    seenText.add(folded);
    if (q.id !== null && !known.has(q.id)) return { ok: false, error: "The questions changed while you were editing. Reload to see them." };
    if (q.id !== null && next.some((n) => n.id === q.id)) return { ok: false, error: "A question is on the list twice. Reload to see the list." };
    // A template question typed back in takes its old id, so its answers and suggestions come back with it.
    const template = q.id === null ? DEFAULT_KICKOFF_QUESTIONS.find((d) => d.text.toLowerCase() === folded && !questions.some((o) => o.id === d.id)) : undefined;
    next.push({ id: q.id ?? template?.id ?? `q_${randomBytes(4).toString("hex")}`, text });
  }
  if (!next.length) return { ok: false, error: "Keep at least one question." };
  if (next.length > MAX_KICKOFF_QUESTIONS) return { ok: false, error: `A kick-off asks at most ${MAX_KICKOFF_QUESTIONS} questions.` };

  const nextIds = new Set(next.map((q) => q.id));
  const added = next.filter((q) => !known.has(q.id));
  const removed = before.filter((q) => !nextIds.has(q.id));
  const renamed = next.flatMap((q) => {
    const was = known.get(q.id);
    return was && was.text !== q.text ? [{ id: q.id, from: was.text, to: q.text }] : [];
  });
  const keptOrder = (list: KickoffQuestion[]) => list.filter((q) => known.has(q.id) && nextIds.has(q.id)).map((q) => q.id).join();
  const reordered = keptOrder(before) !== keptOrder(next);
  const changed = !!(added.length || removed.length || renamed.length || reordered);
  return { ok: true, before, next, added, renamed, removed, reordered, changed, summary: changed ? summary(added.length, renamed.length, removed.length, reordered) : "Nothing changed." };
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** "1 added, 2 renamed and the order changed." */
function summary(added: number, renamed: number, removed: number, reordered: boolean): string {
  const parts = [added && `${n(added, "question", "questions")} added`, renamed && `${renamed} renamed`, removed && `${removed} removed`, reordered && "the order changed"].filter(Boolean) as string[];
  const words = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return words.charAt(0).toUpperCase() + words.slice(1) + ".";
}
