import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import { emit } from "@/lib/decide/context";
import type { Db } from "@/lib/domain/db";
import { REQUIRED_FORM_TIMING } from "@/lib/domain/enums";
import { required_artifacts } from "@/lib/domain/schema";
import type { RequiredFormTiming } from "./listed-forms";

/**
 * D-210. A person corrects what the forms read set on a required form: its name, when it is due and,
 * for "only if", the case. And a person separates a row the read folded into another as a repeat.
 * Either way the row loses its sorted_ai_run_id, as a move does (D-167), so no later sort changes it
 * back, and a renamed form's old name never comes back from Read again (`removedArtifactNames`).
 */

type Row = typeof required_artifacts.$inferSelect;
type Said = { ok: boolean; message: string };

export const FORM_NAME_MAX = 200;
export const FORM_CONDITION_MAX = 200;

export interface FormEdit {
  /** Null or left out keeps it. */
  name?: string | null;
  timing?: string | null;
  /** The case, for only_if; null keeps it, and any timing but only_if clears it. */
  condition?: string | null;
}

type Fields = { name: string; timing: RequiredFormTiming | null; condition: string | null };
const fieldsOf = (a: Row): Fields => ({ name: a.name, timing: a.timing, condition: a.condition });

const live = (db: Db, rfp_id: string, id: string): Row | undefined => {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get();
  return a && a.rfp_id === rfp_id && !a.merged_into ? a : undefined;
};

export const GONE = "That one is gone. Reload to see the list.";

/** What the edit would leave, or why it can't. */
export function formEditOf(db: Db, input: { rfp_id: string; required_artifact_id: string } & FormEdit): { ok: true; row: Row; after: Fields; changed: Array<keyof Fields> } | { ok: false; message: string } {
  const a = live(db, input.rfp_id, input.required_artifact_id);
  if (!a) return { ok: false, message: GONE };
  const name = input.name == null ? a.name : input.name.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, message: "Give the form a name." };
  if (name.length > FORM_NAME_MAX) return { ok: false, message: `Keep the name under ${FORM_NAME_MAX} characters.` };
  if (name !== a.name) {
    const others = db.select({ name: required_artifacts.name, merged_into: required_artifacts.merged_into, id: required_artifacts.required_artifact_id }).from(required_artifacts).where(eq(required_artifacts.rfp_id, input.rfp_id)).all();
    if (others.some((o) => o.id !== a.required_artifact_id && !o.merged_into && o.name.toLowerCase() === name.toLowerCase())) return { ok: false, message: `“${name}” is on the list already.` };
  }
  if (input.timing != null && !(REQUIRED_FORM_TIMING as readonly string[]).includes(input.timing)) return { ok: false, message: "Pick when it is due." };
  const timing = (input.timing ?? a.timing) as RequiredFormTiming | null;
  let condition: string | null = timing === "only_if" ? (input.condition == null ? a.condition : input.condition.replace(/\s+/g, " ").trim().replace(/\.$/, "") || null) : null;
  if (timing === "only_if" && !condition) return { ok: false, message: "Say when it is needed, like “if bidding an alternate brand”." };
  if (condition && condition.length > FORM_CONDITION_MAX) return { ok: false, message: `Keep the case under ${FORM_CONDITION_MAX} characters.` };
  condition = condition ?? null;
  const after: Fields = { name, timing, condition };
  const before = fieldsOf(a);
  const changed = (Object.keys(after) as Array<keyof Fields>).filter((k) => canonical(after[k]) !== canonical(before[k]));
  return { ok: true, row: a, after, changed };
}

/** A person's correction to a form's name, timing or case. A form not sorted yet takes the timing and is a form until moved. */
export function editForm(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string } & FormEdit): Said {
  if (!input.actor_id) return { ok: false, message: "Changing a form needs a named person." };
  const r = formEditOf(db, input);
  if (!r.ok) return r;
  if (!r.changed.length) return { ok: true, message: "Nothing changed." };
  const a = r.row;
  const kind = a.kind ?? (r.after.timing ? "form" : null);
  db.update(required_artifacts)
    .set({ ...r.after, kind, sorted_ai_run_id: null })
    .where(eq(required_artifacts.required_artifact_id, a.required_artifact_id))
    .run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `forms-${input.rfp_id}-${Date.now()}`,
    event_type: "required_artifact.edited",
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: a.timing,
    new_state: r.after.timing,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: {
      artifact: a.name,
      ...(r.after.name !== a.name ? { renamed_to: r.after.name } : {}),
      before: { ...fieldsOf(a), kind: a.kind, sorted_ai_run_id: a.sorted_ai_run_id },
      after: { ...r.after, kind },
      changed: r.changed,
    },
  });
  return { ok: true, message: `${r.after.name} saved.` };
}

/** The rows folded into this one, for "Separate". */
export function mergedInto(db: Db, rfp_id: string, keep_id: string): Row[] {
  return db
    .select()
    .from(required_artifacts)
    .where(and(eq(required_artifacts.rfp_id, rfp_id), eq(required_artifacts.merged_into, keep_id)))
    .all();
}

/** Why a folded row can't be separated, or the row and the one it went into. */
export function unmergeOf(db: Db, input: { rfp_id: string; required_artifact_id: string }): { ok: true; row: Row; keep: Row } | { ok: false; message: string } {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id) return { ok: false, message: GONE };
  if (!a.merged_into) return { ok: false, message: `${a.name} is already its own row on the list.` };
  const keep = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, a.merged_into)).get();
  if (!keep) return { ok: false, message: GONE };
  return { ok: true, row: a, keep };
}

/**
 * A row the read took for a repeat goes back on the list on its own. It keeps its own timing when it
 * had one, else the one it was folded into, so the next sort reads it as sorted and doesn't fold it again.
 * The citations it gave the kept row stay there: they still show where that form is asked for.
 */
export function unmergeForm(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string }): Said {
  if (!input.actor_id) return { ok: false, message: "Separating a form needs a named person." };
  const r = unmergeOf(db, input);
  if (!r.ok) return r;
  const { row: a, keep } = r;
  const set = { merged_into: null, timing: a.timing ?? keep.timing ?? "with_bid", kind: a.kind ?? keep.kind ?? "form", condition: a.timing ? a.condition : keep.condition, sorted_ai_run_id: null };
  db.update(required_artifacts).set(set).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: `forms-${input.rfp_id}-${Date.now()}`,
    event_type: "required_artifact.unmerged",
    actor_type: "user",
    actor_id: input.actor_id,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: {
      artifact: a.name,
      kept: keep.name,
      merged_into: keep.required_artifact_id,
      before: { timing: a.timing, kind: a.kind, condition: a.condition, sorted_ai_run_id: a.sorted_ai_run_id },
      after: { timing: set.timing, kind: set.kind, condition: set.condition },
    },
  });
  return { ok: true, message: `${a.name} is its own row on the list now.` };
}

type Meta = { artifact?: unknown; before?: Record<string, unknown>; after?: Record<string, unknown>; changed?: unknown; merged_into?: unknown; kept?: unknown };

/** Undo this turn: the form's earlier name, timing and case come back, while it still holds what the edit left. */
const reverseEdit: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Meta;
  const a = e.related_object_id ? db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, e.related_object_id)).get() : undefined;
  if (!a || a.merged_into) return { ok: false, why: "The form is gone, so there is nothing to put back." };
  if (!m.before || !m.after) return { ok: false, why: "The record does not say what the form was before, so it stays as it is now." };
  const now = fieldsOf(a);
  if ((["name", "timing", "condition"] as const).some((k) => canonical(now[k]) !== canonical(m.after![k] ?? null))) return { ok: false, why: `${a.name} has changed since, so it stays as it is now.` };
  const back = {
    name: String(m.before.name ?? a.name),
    timing: (m.before.timing ?? null) as Row["timing"],
    condition: (m.before.condition ?? null) as string | null,
    kind: (m.before.kind ?? null) as Row["kind"],
    sorted_ai_run_id: (m.before.sorted_ai_run_id ?? null) as string | null,
  };
  db.update(required_artifacts).set(back).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: a.rfp_id,
    event_type: "required_artifact.edited",
    previous_state: a.timing,
    new_state: back.timing,
    reason: UNDID,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: {
      artifact: a.name,
      ...(back.name !== a.name ? { renamed_to: back.name } : {}),
      before: { ...now, kind: a.kind, sorted_ai_run_id: a.sorted_ai_run_id },
      after: { name: back.name, timing: back.timing, condition: back.condition, kind: back.kind },
      changed: m.changed,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

/** Undo this turn: the separated row folds back into the one it was in, while neither has moved on. */
const reverseUnmerge: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Meta;
  const a = e.related_object_id ? db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, e.related_object_id)).get() : undefined;
  const keep = typeof m.merged_into === "string" ? db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, m.merged_into)).get() : undefined;
  if (!a || !keep || keep.merged_into) return { ok: false, why: "One of the two forms is gone, so they stay apart." };
  if (a.merged_into) return { ok: false, why: `${a.name} is folded into another form already.` };
  if (a.provided) return { ok: false, why: `${a.name} has a file in the package now, so it stays as its own row.` };
  const after = m.after ?? {};
  if (canonical(a.timing) !== canonical(after.timing ?? null) || canonical(a.kind) !== canonical(after.kind ?? null)) return { ok: false, why: `${a.name} has changed since, so it stays as its own row.` };
  const before = m.before ?? {};
  db.update(required_artifacts)
    .set({
      merged_into: keep.required_artifact_id,
      timing: (before.timing ?? null) as Row["timing"],
      kind: (before.kind ?? null) as Row["kind"],
      condition: (before.condition ?? null) as string | null,
      sorted_ai_run_id: (before.sorted_ai_run_id ?? null) as string | null,
    })
    .where(eq(required_artifacts.required_artifact_id, a.required_artifact_id))
    .run();
  appendEvent(db, by.principal, {
    rfp_id: a.rfp_id,
    event_type: "required_artifact.unmerged",
    reason: UNDID,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, kept: keep.name, merged_into: keep.required_artifact_id, folded_back: true, ...reverses(e, by) },
  });
  return { ok: true };
};

export const FORM_REVERSERS = {
  "required_artifact.edited": reverseEdit,
  "required_artifact.unmerged": reverseUnmerge,
} satisfies Record<string, Reverser>;
