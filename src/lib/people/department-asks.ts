import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/domain/events";
import { accounts, department_asks, departments, people, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { expertGroup } from "@/lib/extract/expert-groups";
import { AWAITING_STATES, CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { labelFixer } from "@/lib/rfp/source-label";
import { dueAtFor, dueRefusal, usualDueAt } from "@/lib/review/due-choice";
import { reminderOwner, REMIND_WITHIN_MS, REST_MS } from "@/lib/review/reminders";
import { policy } from "@/config/policy";
import { hiddenRfp } from "@/lib/shell/missing";
import { actorName } from "@/lib/shell/people";
import { clipAtWord } from "@/lib/text/clip";
import { weekdayMonthDay } from "@/lib/format/date";
import { rfpShortName } from "@/lib/rfp/short-name";
import { TSI_ZONE, readInstant, zoneLabel } from "@/lib/time/zone";
import { activeDepartments, departmentRow } from "./departments";

/**
 * D-409. Gates sent to a department as a whole (Finance, HR, Compliance and legal, IT, Other). Each gate is its own item,
 * one open item per gate and department (the database holds it). An open item is one party in the gate's roll-up
 * (`askedByGate`), so a gate sent to Finance never passes on the experts' word while Finance has not answered; answers
 * arrive in D-410. Only open gates are sent; an item whose gate a person decided since is read as closed, never stored.
 * Writers and super admins send, move, change the reply-by date, take back and copy a reminder; every change is one event
 * under the person's name. Nothing here picks a department: a person, or Ask on a person's word, names it.
 */

export type DepartmentSkip = { label: string; why: "decided" | "not_a_gate" | "already_with" | "not_suggested" };
export type DepartmentAskRow = typeof department_asks.$inferSelect;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const gateWords = (labels: string[]) => (labels.length === 1 ? `Gate ${labels[0]}` : `Gates ${list(labels)}`);

/** The department a row's category suggests for its gate (D-578: the row's, never the gate's): the active department with that key, or null when it was archived. */
export function suggestedDepartment(db: Db, rowCategory: string | null): { department_id: string; name: string } | null {
  const key = expertGroup(rowCategory);
  const d = activeDepartments(db).find((x) => x.key === key);
  return d ? { department_id: d.department_id, name: d.name } : null;
}

/** Whether a gate is still a person's to decide: on the list, not decided by anyone. */
const openGate = (g: typeof requirement_gates.$inferSelect | undefined) => !!g && g.final_disposition === "unresolved" && !g.decided_by;

type Planned = { requirement_id: string; label: string };

/** What a send would do, read without writing: the card says it before anything is recorded. */
export function planDepartmentSend(
  db: Db,
  /** `suggested_only`: Ask sends a gate only to the department its category suggests, unless the person named one (D-302 rule for experts). */
  input: { rfp_id: string; requirement_ids: string[]; department_id: string; suggested_only?: boolean },
): { ok: true; department: { department_id: string; name: string }; items: Planned[]; skipped: DepartmentSkip[] } | { ok: false; message: string } {
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (!ids.length) return { ok: false, message: "Choose at least one gate." };
  if (!input.department_id) return { ok: false, message: "Choose a department." };
  const d = departmentRow(db, input.department_id);
  if (!d || d.archived_at) return { ok: false, message: "That department is not on People any more." };
  // As openItems and the item acts read it: a sent, closed or past-deadline RFP sends nothing new, or its items would freeze
  // while the gate still waits on them.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP is not there any more. Reload and try again." };
  if (CLOSED_STATES.has(rfp.lifecycle_state) || AWAITING_STATES.has(rfp.lifecycle_state) || pastDeadline(rfp, new Date())) return { ok: false, message: "The RFP is past its deadline or sent, so nothing new goes to a department." };
  const rows = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, input.rfp_id), inArray(requirements.requirement_id, ids)))
    .all()
    .sort((a, b) => a.ordinal - b.ordinal);
  if (!rows.length) return { ok: false, message: "Those requirements are not on this RFP. Reload and try again." };
  const gates = new Map(
    db
      .select()
      .from(requirement_gates)
      .where(inArray(requirement_gates.requirement_id, rows.map((r) => r.requirement_id)))
      .all()
      .map((g) => [g.requirement_id, g] as const),
  );
  const open = new Set(
    db
      .select({ id: department_asks.requirement_id })
      .from(department_asks)
      .where(and(eq(department_asks.department_id, d.department_id), eq(department_asks.state, "open"), inArray(department_asks.requirement_id, rows.map((r) => r.requirement_id))))
      .all()
      .map((r) => r.id),
  );
  const fix = labelFixer(db, input.rfp_id);
  const items: Planned[] = [];
  const skipped: DepartmentSkip[] = [];
  for (const r of rows) {
    const label = fix(r.source_label) ?? `#${r.ordinal + 1}`;
    const g = gates.get(r.requirement_id);
    if (!g || g.final_disposition === "not_a_gate") skipped.push({ label, why: "not_a_gate" });
    else if (!openGate(g)) skipped.push({ label, why: "decided" });
    // D-578: the row's Expert when a person chose a department, else the department the row's category suggests.
    else if (input.suggested_only && (r.expert_set_by && r.expert_department_id ? r.expert_department_id : suggestedDepartment(db, r.category)?.department_id) !== d.department_id) skipped.push({ label, why: "not_suggested" });
    else if (open.has(r.requirement_id)) skipped.push({ label, why: "already_with" });
    else items.push({ requirement_id: r.requirement_id, label });
  }
  return { ok: true, department: { department_id: d.department_id, name: d.name }, items, skipped };
}

/** The sentence for what a send left out, by reason. */
export function skippedWords(skipped: DepartmentSkip[], department: string): string[] {
  const by = (why: DepartmentSkip["why"]) => skipped.filter((s) => s.why === why).map((s) => s.label);
  const out: string[] = [];
  const decided = by("decided");
  if (decided.length) out.push(`${gateWords(decided)} ${decided.length === 1 ? "is" : "are"} already decided.`);
  const notGate = by("not_a_gate");
  if (notGate.length) out.push(`${notGate.length === 1 ? `Row ${notGate[0]} is` : `Rows ${list(notGate)} are`} not a gate.`);
  const already = by("already_with");
  if (already.length) out.push(`${gateWords(already)} ${already.length === 1 ? "is" : "are"} already with ${department}.`);
  const other = by("not_suggested");
  if (other.length) out.push(`${gateWords(other)} ${other.length === 1 ? "is" : "are"} not suggested for ${department}, so a person sends ${other.length === 1 ? "it" : "them"} there on Requirements.`);
  return out;
}

export type DepartmentSendResult = { ok: true; message: string; send_id: string | null; sent: string[]; due_at: string | null; department: string } | { ok: false; message: string };

/**
 * Sends the open gates to the department, one item each, and settles the RFP's gates. Only an open gate is sent: a gate the
 * experts passed, or a person decided, is decided, and a person reopens it on Requirements first.
 */
export function sendToDepartment(
  db: Db,
  input: { rfp_id: string; requirement_ids: string[]; department_id: string; actor_id: string; due?: string | null; suggested_only?: boolean; now?: Date },
  settle: (db: Db, rfp_id: string, actor_id: string) => unknown,
): DepartmentSendResult {
  if (!input.actor_id) return { ok: false, message: "Sending to a department needs a named person." };
  const refused = input.due ? dueRefusal(input.due, input.now) : null;
  if (refused) return { ok: false, message: refused };
  const plan = planDepartmentSend(db, input);
  if (!plan.ok) return plan;
  const left = skippedWords(plan.skipped, plan.department.name);
  if (!plan.items.length) return { ok: false, message: left.join(" ") || "Nothing to send." };
  const send_id = randomUUID();
  const due_at = input.due ? dueAtFor(input.due) : usualDueAt(policy.sme.default_question_due_days.value, input.now);
  try {
    db.transaction((tx) => {
      for (const it of plan.items) {
        const row = tx
          .insert(department_asks)
          .values({ send_id, department_id: plan.department.department_id, rfp_id: input.rfp_id, requirement_id: it.requirement_id, sent_by: input.actor_id, due_at, ...(input.now ? { sent_at: input.now.toISOString() } : {}) })
          .returning()
          .get();
        logAsk(tx, row, "department.asked", input.actor_id, null, "open", { label: it.label, department: plan.department.name, due_at, send_id });
      }
    });
  } catch {
    return { ok: false, message: "The gates were not sent. Reload and try again." };
  }
  settle(db, input.rfp_id, input.actor_id);
  const labels = plan.items.map((i) => i.label);
  const said = `${gateWords(labels)} ${labels.length === 1 ? "is" : "are"} with ${plan.department.name}.`;
  return { ok: true, message: [said, ...left].join(" "), send_id, sent: labels, due_at, department: plan.department.name };
}

function logAsk(db: Db | Tx, row: DepartmentAskRow, event_type: "department.asked" | "department.ask_moved" | "department.ask_due_changed" | "department.ask_taken_back" | "department.ask_reopened", actor_id: string, previous_state: string | null, new_state: string, metadata: Record<string, unknown>) {
  recordEvent(db, {
    correlation_id: `department-ask-${row.department_ask_id}`,
    rfp_id: row.rfp_id,
    event_type,
    actor_type: "user",
    actor_id,
    previous_state,
    new_state,
    related_object_type: "department_ask",
    related_object_id: row.department_ask_id,
    metadata: { department_id: row.department_id, requirement_id: row.requirement_id, ...metadata },
  });
}

const askRow = (db: Db, id: string) => db.select().from(department_asks).where(eq(department_asks.department_ask_id, id)).get();

/** Why an item cannot be changed, or null. An item whose gate a person decided since is closed to changes. */
function openProblem(db: Db, row: DepartmentAskRow | undefined, viewer: string | null | undefined): string | null {
  if (!row || row.state !== "open") return "That item is not open any more. Reload to see it.";
  // As openItems reads it: another person's practice RFP is not there, and a sent, closed or past-deadline RFP keeps its items as they are.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).get();
  if (!rfp || hiddenRfp(db, rfp.rfp_id, viewer ?? null)) return "That item is not open any more. Reload to see it.";
  if (CLOSED_STATES.has(rfp.lifecycle_state) || AWAITING_STATES.has(rfp.lifecycle_state) || pastDeadline(rfp, new Date())) return "The RFP is past its deadline or sent, so its items stay as they are.";
  const g = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, row.requirement_id)).get();
  if (!openGate(g)) return "The gate is already decided, so the item is closed.";
  return null;
}

type Said = { ok: boolean; message: string };

export function takeBackProblem(db: Db, department_ask_id: string, viewer: string | null): string | null {
  return openProblem(db, askRow(db, department_ask_id), viewer);
}

/** Takes an item back from the department: the row ends, the gate settles again. */
export function takeBackAsk(db: Db, input: { department_ask_id: string; actor_id: string }, settle: (db: Db, rfp_id: string, actor_id: string) => unknown): Said {
  const row = askRow(db, input.department_ask_id);
  const bad = openProblem(db, row, input.actor_id);
  if (bad || !row) return { ok: false, message: bad ?? "That item is not open any more." };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(department_asks).set({ state: "taken_back", closed_by: input.actor_id, closed_at: at }).where(eq(department_asks.department_ask_id, row.department_ask_id)).run();
    logAsk(tx, row, "department.ask_taken_back", input.actor_id, "open", "taken_back", {});
  });
  settle(db, row.rfp_id, input.actor_id);
  return { ok: true, message: `It is no longer with ${departmentRow(db, row.department_id)?.name ?? "the department"}.` };
}

/**
 * D-545. A row that comes off the list (Remove, join) takes its open department items with it, in the caller's
 * transaction: each ends as taken back, the event naming the row. Returns their ids, for Undo of the removal.
 */
export function takeBackWithRow(db: Db | Tx, requirement_id: string, actor_id: string): string[] {
  const open = db.select().from(department_asks).where(and(eq(department_asks.requirement_id, requirement_id), eq(department_asks.state, "open"))).all();
  const at = new Date().toISOString();
  for (const row of open) {
    db.update(department_asks).set({ state: "taken_back", closed_by: actor_id, closed_at: at }).where(eq(department_asks.department_ask_id, row.department_ask_id)).run();
    logAsk(db, row, "department.ask_taken_back", actor_id, "open", "taken_back", { with_row: requirement_id });
  }
  return open.map((r) => r.department_ask_id);
}

/** Undo of that removal: each item it took back is open again with its department, while nothing has closed it another way since. */
export function reopenWithRow(db: Db | Tx, department_ask_ids: readonly string[], actor_id: string): void {
  for (const id of department_ask_ids) {
    const row = askRow(db as Db, id);
    if (!row || row.state !== "taken_back") continue;
    db.update(department_asks).set({ state: "open", closed_by: null, closed_at: null }).where(eq(department_asks.department_ask_id, id)).run();
    logAsk(db, row, "department.ask_reopened", actor_id, "taken_back", "open", { with_row: row.requirement_id });
  }
}

export function moveProblem(db: Db, input: { department_ask_id: string; to_department_id: string; actor_id: string | null }): string | null {
  const row = askRow(db, input.department_ask_id);
  const bad = openProblem(db, row, input.actor_id);
  if (bad || !row) return bad;
  if (!input.to_department_id) return "Choose a department.";
  if (input.to_department_id === row.department_id) return "It is already with that department.";
  const to = departmentRow(db, input.to_department_id);
  if (!to || to.archived_at) return "That department is not on People any more.";
  const there = db
    .select({ id: department_asks.department_ask_id })
    .from(department_asks)
    .where(and(eq(department_asks.requirement_id, row.requirement_id), eq(department_asks.department_id, to.department_id), eq(department_asks.state, "open")))
    .get();
  if (there) return `The gate is already with ${to.name}.`;
  return null;
}

/** Moves an item to another department: the old row ends as moved, a new open row keeps the sender, send and reply-by date. */
export function moveAsk(db: Db, input: { department_ask_id: string; to_department_id: string; actor_id: string }, settle: (db: Db, rfp_id: string, actor_id: string) => unknown): Said {
  const bad = moveProblem(db, input);
  if (bad) return { ok: false, message: bad };
  const row = askRow(db, input.department_ask_id)!;
  const to = departmentRow(db, input.to_department_id)!;
  const from = departmentRow(db, row.department_id)?.name ?? "the department";
  const at = new Date().toISOString();
  db.transaction((tx) => {
    const fresh = tx
      .insert(department_asks)
      .values({ send_id: row.send_id, department_id: to.department_id, rfp_id: row.rfp_id, requirement_id: row.requirement_id, sent_by: row.sent_by, sent_at: row.sent_at, due_at: row.due_at })
      .returning()
      .get();
    tx.update(department_asks).set({ state: "moved", moved_to: fresh.department_ask_id, closed_by: input.actor_id, closed_at: at }).where(eq(department_asks.department_ask_id, row.department_ask_id)).run();
    logAsk(tx, row, "department.ask_moved", input.actor_id, "open", "moved", { from, to: to.name, to_department_id: to.department_id, moved_to: fresh.department_ask_id });
    // The new row's own history starts with the move that made it.
    logAsk(tx, fresh, "department.ask_moved", input.actor_id, null, "open", { from, to: to.name, moved_from: row.department_ask_id });
  });
  settle(db, row.rfp_id, input.actor_id);
  return { ok: true, message: `It is with ${to.name} now.` };
}

export function dueProblem(db: Db, input: { department_ask_id: string; due: string | null; actor_id: string | null }): string | null {
  const bad = openProblem(db, askRow(db, input.department_ask_id), input.actor_id);
  if (bad) return bad;
  if (!input.due) return "Choose a reply-by date.";
  return dueRefusal(input.due);
}

/** Changes an item's reply-by date. */
export function changeAskDue(db: Db, input: { department_ask_id: string; due: string; actor_id: string }): Said {
  const bad = dueProblem(db, input);
  if (bad) return { ok: false, message: bad };
  const row = askRow(db, input.department_ask_id)!;
  const due_at = dueAtFor(input.due);
  if (row.due_at === due_at) return { ok: false, message: "Nothing would change: that is already the reply-by date." };
  db.transaction((tx) => {
    tx.update(department_asks).set({ due_at }).where(eq(department_asks.department_ask_id, row.department_ask_id)).run();
    logAsk(tx, row, "department.ask_due_changed", input.actor_id, row.due_at, due_at, { from: row.due_at, to: due_at });
  });
  return { ok: true, message: "The reply-by date is changed." };
}

const pastDeadline = (rfp: { submission_deadline: string | null; submission_timezone: string | null }, now: Date) => {
  const at = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  return !!at && at.getTime() < now.getTime();
};

export interface OpenItem {
  department_ask_id: string;
  department_id: string;
  department: string;
  rfp_id: string;
  rfp_name: string;
  /** "SGI RFP 26-26": the name the sidebar and the reminder use. */
  rfp_short: string;
  requirement_id: string;
  gate_id: string;
  label: string;
  text: string;
  due_at: string | null;
  late: boolean;
  sent_by: string;
  sent_by_name: string;
  sent_at: string;
  send_id: string;
  writer: string | null;
}

/**
 * Every open item that still counts: its gate is open, its RFP is live (not sent, closed or past its deadline) and, for a
 * viewer, not a practice RFP they cannot see. An item whose gate a person decided is left out here, never rewritten.
 */
export function openItems(db: Db, input: { viewer: string | null; department_id?: string; rfp_id?: string; now?: Date }): OpenItem[] {
  const now = input.now ?? new Date();
  const conds = [eq(department_asks.state, "open")];
  if (input.department_id) conds.push(eq(department_asks.department_id, input.department_id));
  if (input.rfp_id) conds.push(eq(department_asks.rfp_id, input.rfp_id));
  const rows = db
    .select({ a: department_asks, d: departments, r: requirements, g: requirement_gates, rfp: rfp_opportunities })
    .from(department_asks)
    .innerJoin(departments, eq(departments.department_id, department_asks.department_id))
    .innerJoin(requirements, eq(requirements.requirement_id, department_asks.requirement_id))
    .innerJoin(requirement_gates, eq(requirement_gates.requirement_id, department_asks.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, department_asks.rfp_id))
    .where(and(...conds, isNull(departments.archived_at)))
    .all()
    .filter((x) => openGate(x.g) && !CLOSED_STATES.has(x.rfp.lifecycle_state) && !AWAITING_STATES.has(x.rfp.lifecycle_state) && !pastDeadline(x.rfp, now) && !hiddenRfp(db, x.rfp.rfp_id, input.viewer));
  if (!rows.length) return [];
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const fixers = new Map<string, ReturnType<typeof labelFixer>>();
  const fix = (rfp_id: string) => fixers.get(rfp_id) ?? fixers.set(rfp_id, labelFixer(db, rfp_id)).get(rfp_id)!;
  return rows
    .map(({ a, d, r, g, rfp }) => ({
      department_ask_id: a.department_ask_id,
      department_id: d.department_id,
      department: d.name,
      rfp_id: rfp.rfp_id,
      rfp_name: rfp.rfp_name,
      rfp_short: rfpShortName(rfp),
      requirement_id: r.requirement_id,
      gate_id: g.gate_id,
      label: fix(rfp.rfp_id)(r.source_label) ?? `#${r.ordinal + 1}`,
      text: r.requirement_text,
      due_at: a.due_at,
      late: !!a.due_at && a.due_at < now.toISOString(),
      sent_by: a.sent_by,
      sent_by_name: names.get(a.sent_by) ?? actorWords(db, a.sent_by),
      sent_at: a.sent_at,
      send_id: a.send_id,
      writer: rfp.proposal_writer_ids[0] ?? null,
    }))
    .sort((x, y) => (x.due_at ?? "9").localeCompare(y.due_at ?? "9") || x.rfp_name.localeCompare(y.rfp_name));
}

/** A sender's name when the id is an actor id, not a person id. */
function actorWords(db: Db, actor_id: string): string {
  // A signed-in person's actor id names their People row through their account: the full name, never "sarah.anderson".
  const p = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get();
  return p?.name ?? actorName(actor_id);
}

/** The open department parties on each gate of an RFP, for the roll-up: one per department item. */
export function departmentParties(db: Db, rfp_id: string): Map<string, Array<{ department_ask_id: string; department_id: string; name: string; due_at: string | null; sent_at: string }>> {
  const rows = db
    .select({ a: department_asks, d: departments, g: requirement_gates })
    .from(department_asks)
    .innerJoin(departments, eq(departments.department_id, department_asks.department_id))
    .innerJoin(requirement_gates, eq(requirement_gates.requirement_id, department_asks.requirement_id))
    // An archived department's item never waits on a gate: nobody can reach its page to take it back.
    .where(and(eq(department_asks.rfp_id, rfp_id), eq(department_asks.state, "open"), isNull(departments.archived_at)))
    .all();
  const out = new Map<string, Array<{ department_ask_id: string; department_id: string; name: string; due_at: string | null; sent_at: string }>>();
  for (const { a, d, g } of rows) {
    const l = out.get(g.gate_id) ?? [];
    l.push({ department_ask_id: a.department_ask_id, department_id: d.department_id, name: d.name, due_at: a.due_at, sent_at: a.sent_at });
    out.set(g.gate_id, l);
  }
  return out;
}

/** Whether any department item, open or ended, points at a requirement row: such a row is kept on Read again, Undo and Not a gate. */
export function rowHasDepartmentItem(db: Db, requirement_id: string): boolean {
  return !!db.select({ id: department_asks.department_ask_id }).from(department_asks).where(eq(department_asks.requirement_id, requirement_id)).get();
}

export interface DepartmentReminder {
  department_id: string;
  name: string;
  /** Who the line is for: an actor id or a person id (D-304's owner rule). */
  remind: string;
  items: OpenItem[];
  /** The owner's latest copy for this department, while it rests. */
  copied_at: string | null;
}

/** Open items late or due within a day, one reminder per (owner, department), as D-304 does for experts. */
export function departmentReminders(db: Db, input: { viewer: string | null; now?: Date }): DepartmentReminder[] {
  const now = input.now ?? new Date();
  const soon = new Date(now.getTime() + REMIND_WITHIN_MS).toISOString();
  const out = new Map<string, DepartmentReminder>();
  for (const it of openItems(db, { viewer: input.viewer, now })) {
    if (!it.due_at || it.due_at >= soon) continue;
    const remind = reminderOwner(db, it.sent_by, it.writer);
    if (!remind) continue;
    const key = `${remind}|${it.department_id}`;
    const r = out.get(key) ?? { department_id: it.department_id, name: it.department, remind, items: [], copied_at: null };
    r.items.push(it);
    out.set(key, r);
  }
  for (const r of out.values()) {
    const last = lastCopy(db, r.remind, r.department_id);
    r.copied_at = last && now.getTime() - Date.parse(last) < REST_MS ? last : null;
  }
  return [...out.values()].sort((a, b) => (a.items[0].due_at ?? "").localeCompare(b.items[0].due_at ?? ""));
}

function lastCopy(db: Db, remind: string, department_id: string): string | null {
  const copies = db
    .select({ at: workflow_events.event_at, actor: workflow_events.actor_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "department.reminder_copied"), eq(workflow_events.related_object_id, department_id)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  return copies.find((c) => (c.metadata as { remind?: string } | null)?.remind === remind || c.actor === remind)?.at ?? null;
}

/** A gate's words for the reminder: whole words, at most 160 characters, with "…" when cut. */
const shortWords = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  const c = clipAtWord(t, 160);
  return c.length < t.length ? `${c}…` : c;
};

/** The reminder a person pastes into an email or Teams: each open item with its RFP and reply-by date, in plain words. */
/** An item's date in one sentence: "Late. Was due Thu, Nov 5." or "Reply by Tue, Nov 10."; the zone is said once, in DUE_NOTE. */
export function replyWords(item: Pick<OpenItem, "due_at" | "late">): string | null {
  if (!item.due_at) return null;
  const day = weekdayMonthDay(item.due_at, TSI_ZONE);
  return item.late ? `Late. Was due ${day}.` : `Reply by ${day}.`;
}

/** Said once wherever the dates show: every reply-by day ends at the end of that day. */
export const DUE_NOTE = `Each date ends at 11:59 PM ${zoneLabel(TSI_ZONE)} time.`;

export function reminderText(department: string, items: OpenItem[], sender?: string): string {
  // Each line is the gate and its short RFP name, so a long buyer title does not fill the message.
  const lines = items.map((i) => `- ${i.rfp_short}, gate ${i.label}: ${shortWords(i.text)}${i.due_at ? ` ${replyWords(i)}` : ""}`);
  const dated = items.some((i) => i.due_at);
  return [`Hello ${department} team,`, "", `The proposal team is waiting for your answer on ${plural(items.length, "item")}. For each one, please tell us if TSI can meet it as written:`, "", ...lines, ...(dated ? ["", DUE_NOTE] : []), "", "Thank you.", ...(sender ? [sender] : [])].join("\n");
}

/** Records that a person copied the reminder for a department, so their line rests for a day. */
export function recordReminderCopy(db: Db, input: { department_id: string; actor_id: string; remind?: string | null; items: number }): Said {
  const d = departmentRow(db, input.department_id);
  if (!d) return { ok: false, message: "That department is not on People any more." };
  recordEvent(db, {
    correlation_id: `department-reminder-${d.department_id}`,
    rfp_id: null,
    event_type: "department.reminder_copied",
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: null,
    new_state: null,
    related_object_type: "department",
    related_object_id: d.department_id,
    metadata: { remind: input.remind ?? input.actor_id, items: input.items, department: d.name },
  });
  return { ok: true, message: `The reminder for ${d.name} is copied.` };
}

/**
 * D-409. The download link for the gates of one send, as the send dialog gives it: Excel or Word, never both, and only for a
 * send on this RFP to this department. Building the file waits for the person's own click, which records the download.
 */
export function sendFile(
  db: Db,
  input: { rfp_id: string; send_id: string; department_id: string; format: "xlsx" | "docx" },
): { ok: true; file: { href: string; label: string; holds: string } } | { ok: false; error: string } {
  const rows = db
    .select({ sent_at: department_asks.sent_at })
    .from(department_asks)
    .where(and(eq(department_asks.rfp_id, input.rfp_id), eq(department_asks.send_id, input.send_id), eq(department_asks.department_id, input.department_id), eq(department_asks.state, "open")))
    .all();
  const d = departmentRow(db, input.department_id);
  if (!rows.length || !d) return { ok: false, error: "Nothing from that send is still with that department on this RFP." };
  const kind = input.format === "xlsx" ? "Excel" : "Word";
  const q = new URLSearchParams({ send: input.send_id, department: input.department_id, format: input.format });
  return {
    ok: true,
    file: {
      href: `/rfps/${input.rfp_id}/requirements/gates-export?${q.toString()}`,
      label: `Gates sent to ${d.name}, in ${kind}`,
      holds: `The ${plural(rows.length, "gate")} sent to ${d.name}, each with the RFP's words and empty columns for ${d.name}'s answer. Signet records who downloaded it.`,
    },
  };
}
