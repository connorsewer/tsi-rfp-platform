import { count } from "@/lib/format/count";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, people, requirements, rfp_opportunities, tasks, workflow_events } from "@/lib/domain/schema";
import { lastBid, lastBidPhrase } from "@/lib/write/last-time";
import { emit } from "./context";
import { KICKOFF_QUESTIONS } from "./plan";
import { TASK_STATUS_CHOICES, type TaskStatusChoice } from "./task-status";
import { EVALUATION, WIN_THEMES_QUESTION, latestWinThemes, winThemesAnswer } from "./win-themes";

/**
 * D-066 (audit D-07, D-08). The kick-off call's answers, captured on the plan page. They are
 * one `kickoff.answers_recorded` event per save, in the template's question order; the latest
 * save is what the page reads. Suggestions come from what the RFP already knows (extraction,
 * the requirements, the last bid to the same client) and are never recorded until a person
 * saves them.
 */

export interface KickoffRecord {
  answers: string[];
  recorded_by: string;
  recorded_at: string;
}

export interface KickoffSuggestion {
  text: string;
  /** Where it came from, in a few words: "From extraction", "From the 2023 bid". */
  from: string;
}

const Q = {
  services: 0,
  incumbent: 1,
  competitors: 5,
  evaluation: 9,
  references: 10,
  nda: 11,
} as const;

/** The latest saved answers, or null when the kick-off has none on the record. */
export function kickoffAnswers(db: Db, rfp_id: string): KickoffRecord | null {
  const ev = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "kickoff.answers_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!ev) return null;
  const raw = (ev.metadata as { answers?: unknown }).answers;
  const answers = KICKOFF_QUESTIONS.map((_, i) => (Array.isArray(raw) && typeof raw[i] === "string" ? (raw[i] as string) : ""));
  return { answers, recorded_by: ev.actor_id, recorded_at: ev.event_at };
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

/** One suggestion per question, or null where nothing on file answers it. */
export function kickoffPrefill(db: Db, rfp_id: string): Array<KickoffSuggestion | null> {
  const out: Array<KickoffSuggestion | null> = KICKOFF_QUESTIONS.map(() => null);
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return out;

  const scope = rfp.service_scope.length ? rfp.service_scope.join(", ") : (() => {
    const found = foundField(db, rfp_id, "service_scope");
    return found;
  })();
  if (scope) out[Q.services] = { text: cap(scope.replace(/_/g, " ")), from: "From extraction" };

  const last = lastBid(db, rfp_id);
  if (last) {
    const phrase = lastBidPhrase(last);
    out[Q.incumbent] = {
      text: last.outcome === "won" ? `Incumbent. We won ${last.rfp_name} (${phrase}).` : `We bid ${last.rfp_name} (${phrase}).${last.outcome === "lost" ? " Not the incumbent." : ""}`,
      from: `From the ${last.year} bid`,
    };
    if (last.awarded_to) out[Q.competitors] = { text: `${last.awarded_to} won the ${last.year} bid.`, from: `From the ${last.year} debrief` };
  }

  // AI plan 6.2: the win themes the plan drafted. With nothing to draft from, the note says so and there is no text.
  const themes = latestWinThemes(db, rfp_id);
  if (themes) {
    const basis = [themes.bids && count(themes.bids, "past bid"), themes.scoring && "the scoring weights"].filter(Boolean).join(" and ");
    out[WIN_THEMES_QUESTION] = themes.themes.length
      ? { text: winThemesAnswer(themes.themes), from: `Drafted with the plan from ${basis}` }
      : { text: "", from: basis ? "The plan drafted no themes from what's on file" : "No debrief, outcome note or scoring weight is on file for bids like this, so no themes were drafted" };
  }

  const weighted = asking(db, rfp_id, EVALUATION);
  if (weighted.length) out[Q.evaluation] = { text: cited(weighted.length, weighted, "or describes evaluation criteria"), from: "From the requirements" };

  const refs = asking(db, rfp_id, /\breferences?\b/i);
  if (refs.length) out[Q.references] = { text: cited(refs.length, refs, "references"), from: "From the requirements" };

  const nda = asking(db, rfp_id, /non-?disclosure|\bNDA\b|confidentiality agreement/i);
  if (nda.length) out[Q.nda] = { text: cited(nda.length, nda, "a non-disclosure or confidentiality agreement"), from: "From the requirements" };

  return out;
}

export type RecordResult = { ok: true; answered: number } | { ok: false; error: string };

/** A person saves the kick-off answers. Empty answers stay empty; at least one is needed. */
export function recordKickoffAnswers(db: Db, input: { rfp_id: string; actor_id: string; answers: string[]; correlation_id?: string }): RecordResult {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to record the kick-off answers." };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()) {
    return { ok: false, error: "That RFP isn't on file." };
  }
  const answers = KICKOFF_QUESTIONS.map((_, i) => (input.answers[i] ?? "").trim().slice(0, 4000));
  const answered = answeredCount(answers);
  if (answered === 0) return { ok: false, error: "Answer at least one question." };
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: input.correlation_id ?? `kickoff-${input.rfp_id}-${Date.now()}`,
    event_type: "kickoff.answers_recorded",
    actor_type: "user",
    actor_id,
    reason: `${answered} of ${KICKOFF_QUESTIONS.length} kick-off questions answered.`,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { answers, answered },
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
    metadata: { previous_status: task.status, status, title: task.title },
  });
  return { ok: true, changed: true };
}
