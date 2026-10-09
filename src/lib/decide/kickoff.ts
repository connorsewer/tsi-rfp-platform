import { count } from "@/lib/format/count";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, people, requirements, rfp_opportunities, tasks, workflow_events } from "@/lib/domain/schema";
import { lastBid, lastBidPhrase } from "@/lib/write/last-time";
import { emit } from "./context";
import { NO_WAIVER_REASON } from "./plan";
import { DEFAULT_KICKOFF_QUESTIONS, kickoffQuestions, type KickoffQuestion } from "./kickoff-questions";
import { TASK_STATUS_CHOICES, type TaskStatusChoice } from "./task-status";
import { EVALUATION, latestWinThemes, winThemesAnswer } from "./win-themes";
import { latestKickoffDrafts, verbiageAnswer } from "./kickoff-drafts";

/**
 * D-066 (audit D-07, D-08). The kick-off call's answers, captured on the plan page. They are
 * one `kickoff.answers_recorded` event per save; the latest save is what the page reads.
 * Suggestions come from what the RFP already knows (extraction, the requirements, the last bid
 * to the same client) and are never recorded until a person saves them.
 *
 * D-113. A super admin can change the questions (kickoff-questions.ts), so each answer is kept
 * by its question's id with the question's words beside it. Saves from before that kept answers
 * by position in the template's list, and are read back that way.
 */

export interface KickoffItem {
  id: string;
  question: string;
  answer: string;
}

export interface KickoffRecord {
  /** One per question asked now, in the list's order; "" where it has no answer. */
  answers: string[];
  /** Answered questions no longer on the list, in the words they were asked. */
  retired: KickoffItem[];
  /** Everything the save holds. */
  items: KickoffItem[];
  recorded_by: string;
  recorded_at: string;
}

export interface KickoffSuggestion {
  text: string;
  /** Where it came from, in a few words: "From extraction", "From the 2023 bid". */
  from: string;
}

/** What a saved event holds: by id since D-113, by position in the template's list before. */
export function savedItems(metadata: unknown): KickoffItem[] {
  const m = (metadata ?? {}) as { items?: unknown; answers?: unknown };
  if (Array.isArray(m.items)) {
    return m.items.flatMap((it) => {
      const i = (it ?? {}) as Partial<KickoffItem>;
      return typeof i.id === "string" && typeof i.answer === "string" ? [{ id: i.id, question: typeof i.question === "string" ? i.question : "", answer: i.answer }] : [];
    });
  }
  const raw = Array.isArray(m.answers) ? m.answers : [];
  return DEFAULT_KICKOFF_QUESTIONS.map((q, i) => ({ id: q.id, question: q.text, answer: typeof raw[i] === "string" ? (raw[i] as string) : "" }));
}

/** A save laid over the questions asked now. */
export function answersFor(items: readonly KickoffItem[], questions: readonly KickoffQuestion[]): { answers: string[]; retired: KickoffItem[] } {
  const byId = new Map(items.map((i) => [i.id, i] as const));
  const asked = new Set(questions.map((q) => q.id));
  return {
    answers: questions.map((q) => byId.get(q.id)?.answer ?? ""),
    retired: items.filter((i) => !asked.has(i.id) && i.answer.trim()),
  };
}

function latestSave(db: Db, rfp_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "kickoff.answers_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

/** Why the plan went ahead without a kick-off, when it did (approvePlan's `kickoff.waived`); "" when nobody said. */
export function kickoffWaiver(db: Db, rfp_id: string): string | null {
  const e = db
    .select({ reason: workflow_events.reason })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "kickoff.waived")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!e) return null;
  return !e.reason || e.reason === NO_WAIVER_REASON ? "" : e.reason;
}

/** The latest saved answers, or null when the kick-off has none on the record. */
export function kickoffAnswers(db: Db, rfp_id: string, questions: readonly KickoffQuestion[] = kickoffQuestions(db)): KickoffRecord | null {
  const ev = latestSave(db, rfp_id);
  if (!ev) return null;
  const items = savedItems(ev.metadata);
  return { ...answersFor(items, questions), items, recorded_by: ev.actor_id, recorded_at: ev.event_at };
}

export const answeredCount = (answers: readonly string[]) => answers.filter((a) => a.trim()).length;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The newest found value of an extracted field, the person's value first. */
export function foundField(db: Db, rfp_id: string, field_name: string): string | null {
  const rows = db
    .select()
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfp_id), eq(extracted_fields.field_name, field_name)))
    .orderBy(desc(extracted_fields.created_at))
    .all();
  const row = rows.find((r) => r.status === "human_confirmed") ?? rows.find((r) => r.status === "found");
  const value = (row?.human_value ?? row?.normalized_value ?? row?.extracted_value)?.trim();
  return value ? listish(value) : null;
}

/** A found value that may be a JSON list reads as a comma list. */
function listish(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).join(", ");
  } catch {
    // Plain text.
  }
  return value;
}

function asking(db: Db, rfp_id: string, pattern: RegExp): string[] {
  return db
    .select({ text: requirements.requirement_text, label: requirements.source_label })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => pattern.test(r.text))
    .map((r) => r.label?.trim() || r.text.slice(0, 60));
}

function cited(n: number, labels: string[], what: string): string {
  const shown = labels.slice(0, 3).join("; ");
  return `Yes. ${count(n, "requirement")} ${n === 1 ? "asks" : "ask"} for ${what}${shown ? ` (${shown}${labels.length > 3 ? "; and more" : ""})` : ""}.`;
}

/**
 * One suggestion per question asked now, or null where nothing on file answers it. Suggestions
 * belong to the template's questions by id, so they follow a rename and go with a removal.
 */
export function kickoffPrefill(db: Db, rfp_id: string, questions: readonly KickoffQuestion[] = kickoffQuestions(db)): Array<KickoffSuggestion | null> {
  const found = new Map<string, KickoffSuggestion>();
  const out = () => questions.map((q) => found.get(q.id) ?? null);
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return out();

  const scope = rfp.service_scope.length ? rfp.service_scope.join(", ") : (() => {
    const found = foundField(db, rfp_id, "service_scope");
    return found;
  })();
  const volumes = foundField(db, rfp_id, "service_volumes");
  if (scope) found.set("services", { text: `${cap(scope.replace(/_/g, " "))}${volumes ? `. Volumes: ${volumes.replace(/\.$/, "")}.` : ""}`, from: "From extraction" });

  // D-117: the current provider the RFP names, where TSI has no bid of its own to go on.
  const incumbent = foundField(db, rfp_id, "incumbent");
  const tsiHolds = incumbent !== null && /\bTSI\b/i.test(incumbent);
  if (incumbent) {
    found.set("incumbent", { text: tsiHolds ? `Incumbent. The RFP names ${incumbent} as the current provider.` : `New business. The RFP names ${incumbent} as the current provider.`, from: "From the RFP" });
    if (!tsiHolds) found.set("competitors", { text: `${incumbent}, the current provider.`, from: "From the RFP" });
  }

  const last = lastBid(db, rfp_id);
  if (last) {
    const phrase = lastBidPhrase(last);
    found.set("incumbent", {
      text: last.outcome === "won" ? `Incumbent. We won ${last.rfp_name} (${phrase}).` : `We bid ${last.rfp_name} (${phrase}).${last.outcome === "lost" ? " Not the incumbent." : ""}`,
      from: `From the ${last.year} bid`,
    });
    if (last.awarded_to) found.set("competitors", { text: `${last.awarded_to} won the ${last.year} bid.`, from: `From the ${last.year} debrief` });
  }

  // AI plan 6.2: the win themes the plan drafted. With nothing to draft from, the note says so and there is no text.
  const themes = latestWinThemes(db, rfp_id);
  if (themes) {
    const basis = [themes.bids && count(themes.bids, "past bid"), themes.scoring && "the scoring weights"].filter(Boolean).join(" and ");
    found.set("themes", themes.themes.length
      ? { text: winThemesAnswer(themes.themes), from: `Drafted with the plan from ${basis}` }
      : { text: "", from: basis ? "The plan drafted no themes from what's on file" : "No debrief, outcome note or scoring weight is on file for bids like this, so no themes were drafted" });
  }

  // D-117: the problem, the pain points, what the buyer asks for and their own words, drafted with the plan from the RFP.
  const drafts = latestKickoffDrafts(db, rfp_id);
  if (drafts) {
    const from = "Drafted with the plan from the RFP";
    if (drafts.problem) found.set("problem", { text: drafts.problem, from });
    if (drafts.pain_points) found.set("pain_points", { text: drafts.pain_points, from });
    if (drafts.solution) found.set("solution", { text: drafts.solution, from });
    if (drafts.verbiage.length) found.set("verbiage", { text: verbiageAnswer(drafts.verbiage), from: "The buyer's own words, from the RFP" });
  }

  const weighted = asking(db, rfp_id, EVALUATION);
  const criteria = foundField(db, rfp_id, "evaluation_criteria");
  if (weighted.length) found.set("evaluation", { text: cited(weighted.length, weighted, "or describes evaluation criteria"), from: "From the requirements" });
  else if (criteria) found.set("evaluation", { text: `Yes. ${criteria}`, from: "From the RFP" });

  const refs = asking(db, rfp_id, /\breferences?\b/i);
  if (refs.length) found.set("references", { text: cited(refs.length, refs, "references"), from: "From the requirements" });

  const nda = asking(db, rfp_id, /non-?disclosure|\bNDA\b|confidentiality agreement/i);
  if (nda.length) found.set("nda", { text: cited(nda.length, nda, "a non-disclosure or confidentiality agreement"), from: "From the requirements" });

  return out();
}

export type RecordResult = { ok: true; answered: number } | { ok: false; error: string };

/**
 * A person saves the kick-off answers. Empty answers stay empty; at least one is needed.
 * `answers` is by question id (the plan page) or in the order of the questions asked now.
 * `asked` is the questions the form showed, so an answer typed while a super admin removed its
 * question keeps that question's words. Answers to questions no longer asked ride along from the
 * last save, so a save never drops what an earlier one recorded (D-113).
 */
export function recordKickoffAnswers(
  db: Db,
  input: { rfp_id: string; actor_id: string; answers: string[] | Record<string, string>; asked?: readonly KickoffQuestion[]; correlation_id?: string },
): RecordResult {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to record the kick-off answers." };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()) {
    return { ok: false, error: "That RFP isn't on file." };
  }
  const questions = kickoffQuestions(db);
  const clean = (a: unknown) => (typeof a === "string" ? a.trim().slice(0, 4000) : "");
  const given: Map<string, string> = Array.isArray(input.answers)
    ? new Map(questions.map((q, i) => [q.id, clean((input.answers as string[])[i])] as const))
    : new Map(Object.entries(input.answers).map(([id, a]) => [id, clean(a)] as const));

  const asked = new Set(questions.map((q) => q.id));
  const before = latestSave(db, input.rfp_id);
  const earlier = before ? savedItems(before.metadata) : [];
  const wordsOf = new Map([...DEFAULT_KICKOFF_QUESTIONS, ...(input.asked ?? [])].map((q) => [q.id, q.text] as const));
  for (const it of earlier) if (it.question) wordsOf.set(it.id, it.question);

  const items: KickoffItem[] = questions.map((q) => ({ id: q.id, question: q.text, answer: given.get(q.id) ?? "" }));
  // Answered on the form, but the question left the list while it was open.
  for (const [id, answer] of given) if (!asked.has(id) && answer && wordsOf.has(id)) items.push({ id, question: wordsOf.get(id)!, answer });
  // Recorded before, for a question no longer asked.
  for (const it of earlier) if (!asked.has(it.id) && !given.has(it.id) && it.answer.trim()) items.push(it);

  const answered = answeredCount(items.filter((i) => asked.has(i.id)).map((i) => i.answer));
  if (answered === 0) return { ok: false, error: "Answer at least one question." };
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: input.correlation_id ?? `kickoff-${input.rfp_id}-${Date.now()}`,
    event_type: "kickoff.answers_recorded",
    actor_type: "user",
    actor_id,
    reason: `${answered} of ${questions.length} kick-off questions answered.`,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { items, answered },
  });
  return { ok: true, answered };
}

/**
 * A person names who does a plan task, or clears it back to the role (`owner_id: null`).
 * The owner is someone in the roster or the actor themself. One `task.owner_assigned` event.
 */
export function assignTaskOwner(db: Db, input: { rfp_id: string; task_id: string; owner_id: string | null; actor_id: string }): { ok: true; changed: boolean } | { ok: false; error: string } {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const task = db.select().from(tasks).where(and(eq(tasks.task_id, input.task_id), eq(tasks.rfp_id, input.rfp_id))).get();
  if (!task) return { ok: false, error: "That task isn't on this plan." };
  const owner_id = input.owner_id?.trim() || null;
  if (owner_id && owner_id !== actor_id && !db.select({ id: people.person_id }).from(people).where(eq(people.person_id, owner_id)).get()) {
    return { ok: false, error: "That person isn't in the roster." };
  }
  if ((task.owner_id ?? null) === owner_id) return { ok: true, changed: false };
  db.update(tasks).set({ owner_id }).where(eq(tasks.task_id, task.task_id)).run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `task-owner-${task.task_id}-${Date.now()}`,
    event_type: "task.owner_assigned",
    actor_type: "user",
    actor_id,
    previous_state: task.owner_id ?? null,
    new_state: owner_id,
    reason: null,
    related_object_type: "task",
    related_object_id: task.task_id,
    metadata: { previous_owner_id: task.owner_id ?? null, owner_id, owner_role: task.owner_role, title: task.title },
  });
  return { ok: true, changed: true };
}


/**
 * Audit M5 (backlog M2). A person moves a plan task along: started, at risk, blocked, done or
 * dropped. Done stamps `completed_at`; moving it back clears it. One `task.status_changed` event.
 */
export function setTaskStatus(db: Db, input: { rfp_id: string; task_id: string; status: string; actor_id: string }): { ok: true; changed: boolean } | { ok: false; error: string } {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  if (!(TASK_STATUS_CHOICES as readonly string[]).includes(input.status)) return { ok: false, error: "That isn't a task status." };
  const status = input.status as TaskStatusChoice;
  const task = db.select().from(tasks).where(and(eq(tasks.task_id, input.task_id), eq(tasks.rfp_id, input.rfp_id))).get();
  if (!task) return { ok: false, error: "That task isn't on this plan." };
  if (task.status === status) return { ok: true, changed: false };
  const completed_at = status === "complete" ? new Date().toISOString() : null;
  db.update(tasks).set({ status, completed_at }).where(eq(tasks.task_id, task.task_id)).run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `task-status-${task.task_id}-${Date.now()}`,
    event_type: "task.status_changed",
    actor_type: "user",
    actor_id,
    previous_state: task.status,
    new_state: status,
    reason: null,
    related_object_type: "task",
    related_object_id: task.task_id,
    metadata: { previous_status: task.status, status, previous_completed_at: task.completed_at, completed_at, title: task.title },
  });
  return { ok: true, changed: true };
}
