import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";
import { required_artifacts, requirement_gates, requirements, response_items, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { normalize } from "./requirements";

/**
 * Admin-editing gap 5 (audit AE-2). A person adds the question extraction missed, corrects
 * one it got wrong, or takes one out. Each is one event under the person's name.
 *
 * Removing is a soft remove the rest of the app already reads: the row turns into
 * boilerplate (every question list filters on kind "question") with status
 * "not_applicable", so drafting, owners, exports and gates leave it alone, and the row
 * stays so a re-run of extraction still sees its text and doesn't add it back. A question
 * with a draft, an expert question or a settled gate is refused, with a sentence saying why.
 *
 * A correction survives a re-run the same way: extraction only adds rows, never rewrites
 * one, and it reads the wording a person replaced (from `requirement.edited` events) as
 * already seen, so the model's original wording isn't added back as a new question.
 */

export const KINDS = ["question", "instruction", "boilerplate"] as const;
export type RequirementKind = (typeof KINDS)[number];
export type MandatoryLevel = (typeof MANDATORY_LEVEL)[number];

/** The status a removed question carries. Nothing else sets it on a requirement. */
export const REMOVED_STATUS = "not_applicable";

export interface EditResult {
  ok: boolean;
  message: string;
  requirement_id?: string;
}

export interface RequirementInput {
  text: string;
  /** "3.2.1" or "Tab B row 7"; blank for none. */
  label?: string | null;
  mandatory_level: string;
  kind: string;
}

function checkInput(input: RequirementInput): string | null {
  if (!input.text.trim()) return "Write the question first.";
  if (input.text.trim().length > 8000) return "That's too long for one question. Split it into parts.";
  if (!(MANDATORY_LEVEL as readonly string[]).includes(input.mandatory_level)) return "Pick how required it is.";
  if (!(KINDS as readonly string[]).includes(input.kind)) return "Pick what kind of item it is.";
  return null;
}

const cleanLabel = (label: string | null | undefined) => label?.trim().slice(0, 80) || null;

function requirementFor(db: Db, rfp_id: string, requirement_id: string) {
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return r && r.rfp_id === rfp_id && r.status !== REMOVED_STATUS ? r : null;
}

export function addRequirement(db: Db, input: RequirementInput & { rfp_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Adding a question needs a named person." };
  const bad = checkInput(input);
  if (bad) return { ok: false, message: bad };
  const text = input.text.trim();
  const ordinal = db
    .select({ ordinal: requirements.ordinal })
    .from(requirements)
    .where(eq(requirements.rfp_id, input.rfp_id))
    .all()
    .reduce((max, r) => Math.max(max, r.ordinal + 1), 0);
  const row = db
    .insert(requirements)
    .values({
      rfp_id: input.rfp_id,
      ordinal,
      requirement_text: text,
      normalized_requirement: text,
      category: "general",
      kind: input.kind as RequirementKind,
      mandatory_level: input.mandatory_level as MandatoryLevel,
      source_label: cleanLabel(input.label),
      // A person wrote it, so it starts confirmed rather than waiting on review.
      status: "confirmed",
    })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    new_state: row.kind,
    related_object_type: "requirement",
    related_object_id: row.requirement_id,
    metadata: { text, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind },
  });
  return { ok: true, message: row.source_label ? `${row.source_label} added.` : "Question added.", requirement_id: row.requirement_id };
}

/** What still hangs off a question: drafts and expert questions. Plain words for a refusal. */
export function requirementDependents(db: Db, requirement_id: string): { drafts: number; sme_questions: number; gate: string | null } {
  const drafts = db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).all().length;
  const sme = db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(eq(sme_questions.requirement_id, requirement_id)).all().length;
  const gate = db
    .select({ d: requirement_gates.final_disposition })
    .from(requirement_gates)
    .where(and(eq(requirement_gates.requirement_id, requirement_id), ne(requirement_gates.final_disposition, "not_a_gate")))
    .get();
  return { drafts, sme_questions: sme, gate: gate?.d ?? null };
}

/** "It has a draft answer and an expert question", or null when nothing needs it. */
function hangsOff(d: ReturnType<typeof requirementDependents>): string | null {
  const parts: string[] = [];
  if (d.drafts) parts.push(d.drafts === 1 ? "a draft answer" : `${d.drafts} draft answers`);
  if (d.sme_questions) parts.push(d.sme_questions === 1 ? "an expert question" : `${d.sme_questions} expert questions`);
  return parts.length ? `It has ${parts.join(" and ")}` : null;
}

export function editRequirement(db: Db, input: RequirementInput & { rfp_id: string; requirement_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Correcting a question needs a named person." };
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That question is gone. Reload and try again." };
  const bad = checkInput(input);
  if (bad) return { ok: false, message: bad };
  const text = input.text.trim();
  const label = cleanLabel(input.label);
  const next = { requirement_text: text, source_label: label, mandatory_level: input.mandatory_level as MandatoryLevel, kind: input.kind as RequirementKind };
  const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind };
  const changed = (Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== before[k]);
  if (changed.length === 0) return { ok: true, message: "Nothing changed." };
  if (r.kind === "question" && next.kind !== "question") {
    const why = hangsOff(requirementDependents(db, r.requirement_id));
    if (why) return { ok: false, message: `${why}, so it has to stay a question.` };
  }
  db.update(requirements)
    .set({ ...next, ...(next.requirement_text !== r.requirement_text ? { normalized_requirement: text } : {}) })
    .where(eq(requirements.requirement_id, r.requirement_id))
    .run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.edited",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    // The earlier wording stays on the record, and a re-run of extraction reads it as already seen.
    metadata: { changed, before: { ...before, normalized_requirement: r.normalized_requirement }, after: next },
  });
  return { ok: true, message: `${label ?? "Question"} saved.`, requirement_id: r.requirement_id };
}

const KIND_WORDS: Record<RequirementKind, string> = { question: "Question to answer", instruction: "Instruction", boilerplate: "Boilerplate" };

/**
 * Several requirements' kind at once (WR Berkley, 6 Oct: a capability list read as 50-odd
 * Instructions, one Edit each). Each change is its own `requirement.edited` event, as one Edit
 * would make, so a re-read keeps them. A question with a draft or an expert question stays a
 * question, and the message says how many.
 */
export function changeRequirementKinds(db: Db, input: { rfp_id: string; requirement_ids: string[]; kind: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Changing the kind needs a named person." };
  if (!(KINDS as readonly string[]).includes(input.kind)) return { ok: false, message: "Pick what kind of item they are." };
  const kind = input.kind as RequirementKind;
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (ids.length === 0) return { ok: false, message: "Pick at least one requirement." };
  const correlation_id = randomUUID();
  let changed = 0;
  let held = 0;
  let gone = 0;
  for (const id of ids) {
    const r = requirementFor(db, input.rfp_id, id);
    if (!r) {
      gone++;
      continue;
    }
    if (r.kind === kind) continue;
    if (r.kind === "question" && hangsOff(requirementDependents(db, r.requirement_id))) {
      held++;
      continue;
    }
    db.update(requirements).set({ kind }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    const before = { requirement_text: r.requirement_text, source_label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind };
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "requirement.edited",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { changed: ["kind"], before: { ...before, normalized_requirement: r.normalized_requirement }, after: { ...before, kind } },
    });
    changed++;
  }
  const parts = [changed ? `${changed} marked ${KIND_WORDS[kind]}.` : `Nothing changed.`];
  if (held) parts.push(`${held === 1 ? "1 stays a question: it has" : `${held} stay questions: they have`} a draft or an expert question.`);
  if (gone) parts.push(`${gone} ${gone === 1 ? "was" : "were"} removed by someone else.`);
  return { ok: changed > 0 || held === 0, message: parts.join(" ") };
}

export function removeRequirement(db: Db, input: { rfp_id: string; requirement_id: string; actor_id: string; reason?: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Removing a question needs a named person." };
  const r = requirementFor(db, input.rfp_id, input.requirement_id);
  if (!r) return { ok: false, message: "That question is already gone. Reload to see the list." };
  const d = requirementDependents(db, r.requirement_id);
  const why = hangsOff(d);
  if (why) return { ok: false, message: `${why} that ${d.drafts + d.sme_questions === 1 ? "depends" : "depend"} on it, so it can't be removed.` };
  if (d.gate) return { ok: false, message: "It has a gate. Record the gate as not a gate first, then remove the question." };
  db.update(requirements).set({ kind: "boilerplate", status: REMOVED_STATUS }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.removed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: r.kind,
    new_state: REMOVED_STATUS,
    reason: input.reason?.trim() || null,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { text: r.requirement_text, label: r.source_label, kind: r.kind, status: r.status },
  });
  return { ok: true, message: `${r.source_label ?? "Question"} removed.` };
}

/**
 * A form or attachment the instructions name that extraction missed. Its name is the
 * record; a second one with the same name is refused.
 */
export function addRequiredArtifact(db: Db, input: { rfp_id: string; name: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Adding a form needs a named person." };
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, message: "Name the form or attachment first." };
  if (name.length > 200) return { ok: false, message: "That name is too long. Keep it under 200 characters." };
  const existing = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, input.rfp_id)).all();
  const same = existing.find((a) => normalize(a.name) === normalize(name));
  if (same) return { ok: false, message: `${same.name} is already on the list.` };
  const row = db.insert(required_artifacts).values({ rfp_id: input.rfp_id, name }).returning().get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.added",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "required_artifact",
    related_object_id: row.required_artifact_id,
    metadata: { artifact: name },
  });
  return { ok: true, message: `${name} added.` };
}

/**
 * One the instructions don't ask for after all. A provided one is refused until it's
 * cleared, so a file someone attached doesn't drop off the submission unnoticed. The
 * name stays on the event, and a re-run of extraction reads it and doesn't add it back.
 */
export function removeRequiredArtifact(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Removing a form needs a named person." };
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id) return { ok: false, message: "That one is already gone. Reload to see the list." };
  if (a.provided) return { ok: false, message: `${a.name} is marked provided. Remove the file or the mark first, then take it off the list.` };
  db.delete(required_artifacts).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.removed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, ai_run_id: a.ai_run_id, source_reference_ids: a.source_reference_ids },
  });
  return { ok: true, message: `${a.name} taken off the list.` };
}
