import { eq } from "drizzle-orm";
import { policy, policyEntries, type PolicyValue } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { policy_values } from "@/lib/domain/schema";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-090. A super admin approves a policy value, or changes it, on /policy. The code's values
 * (src/config/policy.ts) are the proposals; a `policy_values` row records a decision on one, and
 * is laid over the shared `policy` object when the app opens its database and again on every
 * save, so each reader keeps reading `policy.x.y.value` as before. Environment overrides that
 * readers already honour (AUTOPILOT_CAP_USD, the spend ceilings) still win.
 */

type Entry = PolicyValue<unknown>;

/** What the code proposed, kept before any row is laid over it, so Reset can put it back. */
const PROPOSED = new Map(policyEntries().map(({ path, entry }) => [path, { value: structuredClone(entry.value), status: entry.status, approved_by: entry.approved_by, approved_at: entry.approved_at }]));

function entryAt(path: string): Entry | null {
  const [group, key] = path.split(".");
  const g = (policy as unknown as Record<string, Record<string, Entry>>)[group];
  return g?.[key] ?? null;
}

export type PolicyEditor =
  | { kind: "number"; min: number; max: number; step: number; integer: boolean }
  | { kind: "map"; keys: string[]; min: number; max: number; step: number; integer: boolean }
  | { kind: "choice"; options: string[] }
  | { kind: "text"; max: number }
  | null;

// D-255: the number check only flags, so its mode is approved as it is, not picked ("reject" was never built).
const CHOICES: Record<string, string[]> = { "library.carry_rfp_approvals": ["package_out", "approved"] };
/** Values that are words a document prints, changed here like a number. */
const TEXTS: Record<string, number> = { "export.ai_unedited_line": 300 };

/** How a value may be changed in the app. Lists change in code; null means approve only. */
export function editorFor(path: string): PolicyEditor {
  const proposed = PROPOSED.get(path)?.value;
  if (CHOICES[path]) return { kind: "choice", options: CHOICES[path] };
  if (TEXTS[path]) return { kind: "text", max: TEXTS[path] };
  const key = path.split(".").pop() ?? "";
  const bounds = (sample: number) => {
    if (key.endsWith("_weights")) return { min: 0, max: 5, step: 0.1, integer: false };
    if (key.endsWith("_usd")) return { min: 0, max: 100_000_000, step: sample >= 1000 ? 1000 : 1, integer: false };
    if (/_(hours|days|months|calls|max)$/.test(key)) return { min: key.endsWith("_max") ? 0 : 1, max: 1_000_000, step: 1, integer: true };
    if (sample >= 0 && sample <= 1) return { min: 0, max: 1, step: 0.01, integer: false };
    return { min: 0, max: 1_000_000, step: 1, integer: Number.isInteger(sample) };
  };
  if (typeof proposed === "number") return { kind: "number", ...bounds(proposed) };
  if (proposed && typeof proposed === "object" && !Array.isArray(proposed)) {
    const values = Object.values(proposed as Record<string, unknown>);
    if (values.length && values.every((v) => typeof v === "number")) return { kind: "map", keys: Object.keys(proposed), ...bounds(values[0] as number) };
  }
  return null;
}

/** Why a value can't be saved, in words, or null. */
export function policyProblem(path: string, value: unknown): string | null {
  const ed = editorFor(path);
  if (!ed) return "This one changes in code.";
  const checkNumber = (n: unknown, what: string) => {
    if (typeof n !== "number" || !Number.isFinite(n)) return `${what} has to be a number.`;
    if (ed.kind === "choice" || ed.kind === "text") return null;
    if (ed.integer && !Number.isInteger(n)) return `${what} has to be a whole number.`;
    if (n < ed.min || n > ed.max) return `${what} has to be between ${ed.min.toLocaleString("en-US")} and ${ed.max.toLocaleString("en-US")}.`;
    return null;
  };
  if (ed.kind === "choice") return typeof value === "string" && ed.options.includes(value) ? null : `Choose one of ${ed.options.join(" or ")}.`;
  if (ed.kind === "text") {
    if (typeof value !== "string" || !value.trim()) return "Write the sentence.";
    // Word prints a line break or a control character as nothing, so the sentence is one line of plain text.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) return "Use plain text, with no special characters.";
    return value.length > ed.max ? `Keep it to ${ed.max} characters.` : null;
  }
  if (ed.kind === "number") return checkNumber(value, "The value");
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Every entry needs a value.";
  const v = value as Record<string, unknown>;
  for (const k of ed.keys) {
    const problem = checkNumber(v[k], k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
    if (problem) return problem;
  }
  return Object.keys(v).every((k) => ed.keys.includes(k)) ? null : "Entries cannot be added here.";
}

function lay(path: string, row: { value_json: unknown; approved_by: string; approved_at: string; note: string | null } | null) {
  const entry = entryAt(path);
  const proposed = PROPOSED.get(path);
  if (!entry || !proposed) return;
  entry.value = row && row.value_json != null ? structuredClone(row.value_json) : structuredClone(proposed.value);
  entry.status = row ? "approved" : proposed.status;
  // A value approved in code (config/policy.ts `approved`) keeps that record until a row replaces it.
  entry.approved_by = row?.approved_by ?? proposed.approved_by;
  entry.approved_at = row?.approved_at ?? proposed.approved_at;
  entry.approved_note = row?.note ?? null;
}

/** Lays every recorded decision over `policy`. Called once when the app opens its database. */
export function applyPolicyValues(db: Db) {
  for (const row of db.select().from(policy_values).all()) if (PROPOSED.has(row.path)) lay(row.path, row);
}

export interface PolicyResult {
  ok: boolean;
  message: string;
}

function log(db: Db, event_type: WorkflowEventType, actor_id: string, path: string, previous: unknown, next: unknown, note: string | null) {
  recordEvent(db, {
    correlation_id: `policy-${crypto.randomUUID()}`,
    rfp_id: null,
    actor_type: "user",
    actor_id,
    event_type,
    previous_state: previous === undefined ? null : JSON.stringify(previous),
    new_state: next === undefined ? null : JSON.stringify(next),
    related_object_type: "policy_value",
    related_object_id: path,
    metadata: note ? { note } : {},
  });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const cleanNote = (note: string | null | undefined) => note?.trim().slice(0, 500) || null;

export function approvePolicy(db: Db, input: { path: string; actor_id: string; note?: string | null }, now: Date = new Date()): PolicyResult {
  const entry = entryAt(input.path);
  if (!entry || !PROPOSED.has(input.path)) return { ok: false, message: "That policy value does not exist." };
  const current = db.select().from(policy_values).where(eq(policy_values.path, input.path)).get();
  const row = { path: input.path, value_json: current?.value_json ?? null, approved_by: input.actor_id, approved_at: now.toISOString(), note: cleanNote(input.note) };
  db.insert(policy_values).values(row).onConflictDoUpdate({ target: policy_values.path, set: row }).run();
  log(db, "policy.approved", input.actor_id, input.path, undefined, entry.value, row.note);
  lay(input.path, row);
  return { ok: true, message: "Approved." };
}

/** Sets a new value, approved by the person who set it. */
export function changePolicy(db: Db, input: { path: string; value: unknown; actor_id: string; note?: string | null }, now: Date = new Date()): PolicyResult {
  const entry = entryAt(input.path);
  const proposed = PROPOSED.get(input.path);
  if (!entry || !proposed) return { ok: false, message: "That policy value does not exist." };
  const problem = policyProblem(input.path, input.value);
  if (problem) return { ok: false, message: problem };
  // A sentence is saved as one line: trimmed, every run of spaces and line breaks one space.
  if (editorFor(input.path)?.kind === "text") input = { ...input, value: String(input.value).replace(/\s+/g, " ").trim() };
  const previous = structuredClone(entry.value);
  const row = { path: input.path, value_json: same(input.value, proposed.value) ? null : input.value, approved_by: input.actor_id, approved_at: now.toISOString(), note: cleanNote(input.note) };
  db.insert(policy_values).values(row).onConflictDoUpdate({ target: policy_values.path, set: row }).run();
  log(db, "policy.changed", input.actor_id, input.path, previous, input.value, row.note);
  lay(input.path, row);
  return { ok: true, message: same(previous, input.value) ? "Approved." : "Changed and approved." };
}

/** Back to the code's proposal, pending approval again. */
export function resetPolicy(db: Db, input: { path: string; actor_id: string }): PolicyResult {
  const entry = entryAt(input.path);
  const proposed = PROPOSED.get(input.path);
  if (!entry || !proposed) return { ok: false, message: "That policy value does not exist." };
  const current = db.select().from(policy_values).where(eq(policy_values.path, input.path)).get();
  if (!current) return { ok: true, message: "It is already the proposal." };
  db.delete(policy_values).where(eq(policy_values.path, input.path)).run();
  log(db, "policy.reset", input.actor_id, input.path, entry.value, proposed.value, null);
  lay(input.path, null);
  return { ok: true, message: "Back to the proposal, pending approval." };
}

/** The proposal the code makes, for "Proposed: …" beside a changed value. */
export const proposedValue = (path: string) => PROPOSED.get(path)?.value;
