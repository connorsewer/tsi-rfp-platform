import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { expert_documents, people, requirement_gates, requirements, sme_questions } from "@/lib/domain/schema";
import { choiceWords } from "@/lib/extract/choice-words";
import { recordEvent } from "@/lib/domain/events";
import type { SME_VERDICT } from "@/lib/domain/enums";
import { decideGate, expertPass, passedByExperts, reopenExpertPass } from "@/lib/extract/gates";
import { liveChoiceIds } from "@/lib/extract/live-choices";
import { rangeOf } from "./expert-document";
import { departmentParties } from "@/lib/people/department-asks";
import { askKind, askKindsWhere } from "./ask-kinds";

/**
 * D-271. Each expert asked about a gate says, for themselves, whether TSI meets it. The gate's state is
 * read from those verdicts, never stored as one "expert decided" field: it clears only when every expert
 * asked says TSI meets it, and any "can't as written" leaves it open for the person who sent it.
 * Answers alone never count.
 */

export type Verdict = (typeof SME_VERDICT)[number];

export interface AskedExpert {
  sme_question_id: string;
  person_id: string;
  name: string;
  verdict: Verdict | null;
  verdict_at: string | null;
  /** Their words beside the verdict: why not, or what TSI has. */
  note: string | null;
  /** Asked on the gate's own row, or once for a whole section that holds it ("only confirm"). */
  via: "row" | "section";
  due_at: string | null;
  answered_at: string | null;
  /** D-402: on a one-choice gate, the choice row this expert named with "We meet this"; null when none. */
  choice: string | null;
  /**
   * D-409: set when the party is a department asked as a whole (then `person_id` is the department's id and
   * `sme_question_id` the department item's). One party in the roll-up; its verdict comes with D-410.
   */
  department_id?: string;
}

/**
 * D-455: "redirected" is a gate someone said is not theirs, with nobody left who said TSI meets it after them: every
 * other expert said meets before that, or nobody else was asked. It never passes and never reopens a gate; it waits
 * for a new "meets" or a person's decision, and Today shows it to the person who sent it.
 */
export type GateVerdictState = "waiting" | "meets" | "cannot" | "redirected";

/** Statuses of a question that is the expert's: sent and not taken back. */
const ASKED = ["approved_for_dispatch", "awaiting_response", "overdue", "answered"] as const;

/** Every expert asked about each gate on the RFP, by gate id, oldest first. */
export function askedByGate(db: Db, rfp_id: string): Map<string, AskedExpert[]> {
  const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().filter((g) => g.final_disposition !== "not_a_gate");
  const out = new Map<string, AskedExpert[]>();
  if (!gates.length) return out;
  const gateByRow = new Map(gates.map((g) => [g.requirement_id, g.gate_id] as const));
  const qs = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, rfp_id), inArray(sme_questions.status, [...ASKED])))
    .all()
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const confirming = new Map(
    db
      .select()
      .from(expert_documents)
      .where(and(eq(expert_documents.rfp_id, rfp_id), inArray(expert_documents.ask_kind, askKindsWhere((k) => k.coversGates))))
      .all()
      .map((d) => [d.expert_document_id, d] as const),
  );
  const rangeRows = new Map<string, string[]>();
  const rowsOf = (doc: typeof expert_documents.$inferSelect) => {
    // D-399: a send that froze its gate rows counts on those only, so a gate added under the heading later stays open.
    if (doc.covered_requirement_ids) return doc.covered_requirement_ids;
    let rows = rangeRows.get(doc.expert_document_id);
    if (!rows) {
      const range = rangeOf(db, rfp_id, doc.heading_requirement_id ? { heading_requirement_id: doc.heading_requirement_id } : { package_item_id: doc.package_item_id! });
      rows = range.ok ? range.rows.map((r) => r.requirement_id) : [];
      rangeRows.set(doc.expert_document_id, rows);
    }
    return rows;
  };
  const add = (row: string, gate_id: string, q: (typeof qs)[number], via: AskedExpert["via"]) => {
    const list = out.get(gate_id) ?? [];
    const choice = q.gate_choices?.[row] ?? null;
    list.push({ sme_question_id: q.sme_question_id, person_id: q.sme_person_id!, name: names.get(q.sme_person_id!) ?? "Someone", verdict: q.verdict ?? null, verdict_at: q.verdict_at, note: q.answer_text?.trim() || null, via, due_at: q.due_at, answered_at: q.answered_at, choice });
    out.set(gate_id, list);
  };
  for (const q of qs) {
    if (!q.sme_person_id) continue;
    const doc = q.expert_document_id ? confirming.get(q.expert_document_id) : undefined;
    if (doc) {
      for (const row of rowsOf(doc)) {
        const g = gateByRow.get(row);
        if (g) add(row, g, q, "section");
      }
      continue;
    }
    const g = q.requirement_id ? gateByRow.get(q.requirement_id) : undefined;
    if (g) add(q.requirement_id!, g, q, "row");
  }
  // D-409: each department item open on a gate is one more party, waiting until the department answers (D-410).
  for (const [gate_id, parties] of departmentParties(db, rfp_id)) {
    if (!gates.some((g) => g.gate_id === gate_id)) continue;
    const l = out.get(gate_id) ?? [];
    for (const d of parties)
      l.push({ sme_question_id: d.department_ask_id, person_id: d.department_id, department_id: d.department_id, name: d.name, verdict: null, verdict_at: null, note: null, via: "row", choice: null, due_at: d.due_at, answered_at: null });
    out.set(gate_id, l);
  }
  return out;
}

/**
 * What the experts asked about a gate say together: null when nobody was asked. D-402: a one-choice gate (`choices`)
 * passes only when every expert says TSI meets it and they all name the same choice; a "meets" with no choice, or
 * experts who name different choices, leave it waiting for a person (`choiceSplit` says which).
 */
export function verdictState(asked: AskedExpert[] | undefined, choices?: readonly string[] | null): GateVerdictState | null {
  if (!asked?.length) return null;
  if (asked.some((a) => a.verdict === "cannot")) return "cannot";
  // D-455: "not ours" leaves the sign-off, and a pass needs a "meets" said after the last "not ours".
  const signing = asked.filter((a) => a.verdict !== "not_ours");
  if (signing.length < asked.length) {
    if (!signing.length) return "redirected";
    const rest = verdictState(signing, choices);
    if (rest !== "meets") return rest;
    return latest(signing) > latest(asked.filter((a) => a.verdict === "not_ours")) ? "meets" : "redirected";
  }
  if (!asked.every((a) => a.verdict === "meets")) return "waiting";
  if (!choices?.length) return "meets";
  const named = asked.map((a) => (a.choice && choices.includes(a.choice) ? a.choice : null));
  return named.every((c) => c && c === named[0]) ? "meets" : "waiting";
}

/** D-402: the different choices experts named on one gate, each with who named it; empty unless they differ. */
export function choiceSplit(asked: AskedExpert[] | undefined): Array<{ choice: string; names: string[] }> {
  const by = new Map<string, string[]>();
  for (const a of asked ?? []) if (a.verdict === "meets" && a.choice) by.set(a.choice, [...(by.get(a.choice) ?? []), a.name]);
  return by.size > 1 ? [...by].map(([choice, names]) => ({ choice, names })) : [];
}

const latest = (asked: AskedExpert[]) => asked.map((a) => a.verdict_at ?? "").sort().at(-1) ?? "";

const names = (asked: AskedExpert[]) => {
  const n = [...new Set(asked.map((a) => a.name))];
  return n.length <= 1 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};

/** D-402: ", with <choice>" on a one-choice gate's pass, in the choice row's words. */
function chosen(db: Db, live: readonly string[], list: AskedExpert[]): string {
  const id = live.length ? list[0]?.choice : null;
  const row = id ? db.select({ text: requirements.requirement_text }).from(requirements).where(eq(requirements.requirement_id, id)).get() : undefined;
  return row ? `, with ${choiceWords(row.text)}` : "";
}

/**
 * After a verdict changes: a gate every expert asked says TSI meets is recorded a pass, under the last of
 * them; a pass the experts recorded opens again when one now says it can't or is not theirs, or someone new is asked.
 * A gate a person decided on the gate form stays as they left it.
 */
export function settleGates(db: Db, rfp_id: string, gate_ids: string[], actor_id: string): Array<{ gate_id: string; to: "pass" | "unresolved" }> {
  if (!gate_ids.length) return [];
  const asked = askedByGate(db, rfp_id);
  const changed: Array<{ gate_id: string; to: "pass" | "unresolved" }> = [];
  for (const gate of db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, gate_ids)).all()) {
    const list = asked.get(gate.gate_id) ?? [];
    const live = liveChoiceIds(db, gate);
    const state = verdictState(list, live);
    // D-455: who said it is not theirs is not among those who clear it.
    const signing = list.filter((a) => a.verdict !== "not_ours");
    const notes = state === "meets" ? `Every expert asked said TSI meets it: ${names(signing)}${chosen(db, live, signing)}.` : "";
    // D-402: an experts' pass whose named choice has since changed is recorded again with the choice named now. It
    // compares the choice row id, so an edit to the chosen row's words leaves the pass as it is.
    const choice = state === "meets" && live.length ? (signing[0]?.choice ?? null) : null;
    const passed = choice ? expertPass(db, gate) : null;
    const stale = passed !== null && (passed.choice ? passed.choice !== choice : gate.decision_notes !== notes);
    if (stale) {
      const re = reopenExpertPass(db, { gate_id: gate.gate_id, actor_id, reason: "The expert now names a different choice." });
      if (re.ok) Object.assign(gate, { final_disposition: "unresolved", decided_by: null });
    }
    if (state === "meets" && gate.final_disposition === "unresolved" && !gate.decided_by) {
      // The expert whose "meets" cleared it; else whoever said so last. D-455: never one who said it is not theirs.
      const last = signing.find((a) => a.person_id === actor_id) ?? [...signing].sort((a, b) => (a.verdict_at ?? "").localeCompare(b.verdict_at ?? "")).at(-1)!;
      const done = decideGate(db, { gate_id: gate.gate_id, final_disposition: "pass", decided_by: last.person_id, notes, correlation_id: `verdicts-${gate.gate_id}`, source: "experts", ...(choice ? { choice } : {}) });
      if (done.ok) changed.push({ gate_id: gate.gate_id, to: "pass" });
    } else if ((state === "cannot" || state === "waiting" || state === "redirected") && passedByExperts(db, gate)) {
      // D-455: a pass with nobody behind it any more, as when the one who said meets now says it is not theirs.
      const notOurs = list.filter((a) => a.verdict === "not_ours" && (a.verdict_at ?? "") >= latest(signing));
      const differ = state === "waiting" && signing.length > 0 && signing.every((a) => a.verdict === "meets");
      const waiting = list.filter((a) => a.department_id && !a.verdict);
      const why =
        state === "redirected"
          ? `${names(notOurs)} now say${notOurs.length === 1 ? "s" : ""} it is not theirs.`
          : state === "cannot"
          ? `${names(list.filter((a) => a.verdict === "cannot"))} now say${list.filter((a) => a.verdict === "cannot").length === 1 ? "s" : ""} TSI cannot meet it as written.`
          : waiting.length
            ? `${names(waiting)} ${waiting.length === 1 ? "was asked and has not" : "were asked and have not"} said yet.`
            : differ
              ? "The experts now name different choices."
              : "Someone else was asked and has not said yet.";
      const done = reopenExpertPass(db, { gate_id: gate.gate_id, actor_id, reason: why });
      if (done.ok) changed.push({ gate_id: gate.gate_id, to: "unresolved" });
    }
  }
  return changed;
}

/**
 * After who is asked changes (a send, a gate sent on its own, a review closed or reopened, a question
 * passed to someone else): every gate on the RFP is read again, so a new expert opens an experts' pass,
 * and a withdrawn "can't" no longer holds one back.
 */
export function settleRfp(db: Db, rfp_id: string, actor_id: string) {
  const ids = db.select({ id: requirement_gates.gate_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().map((g) => g.id);
  return settleGates(db, rfp_id, ids, actor_id);
}

/** The gates one expert question speaks to: its own row's, or every gate in the section it confirms. */
export function gatesOfQuestion(db: Db, sme_question_id: string): { rfp_id: string; gate_ids: string[] } | null {
  const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
  if (!q) return null;
  const ids = [...askedByGate(db, q.rfp_id).entries()].filter(([, list]) => list.some((a) => a.sme_question_id === q.sme_question_id)).map(([id]) => id);
  return { rfp_id: q.rfp_id, gate_ids: ids };
}

/** Whether one question asks its expert about a gate: on a gate's own row, or confirming a whole section. */
export function asksAboutGate(db: Db | Tx, q: typeof sme_questions.$inferSelect): boolean {
  if (q.expert_document_id) {
    const doc = db.select({ kind: expert_documents.ask_kind }).from(expert_documents).where(eq(expert_documents.expert_document_id, q.expert_document_id)).get();
    if (doc && askKind(doc.kind).coversGates) return true;
  }
  if (!q.requirement_id) return false;
  const gate = db.select({ d: requirement_gates.final_disposition }).from(requirement_gates).where(eq(requirement_gates.requirement_id, q.requirement_id)).get();
  return !!gate && gate.d !== "not_a_gate";
}

export { MEETS_WORDS } from "./verdict-words";

/**
 * Records one expert's verdict on their gate question, as them, and settles the gates it speaks to.
 * The caller has checked the link and that the question is theirs and asks about a gate.
 */
export function recordVerdict(
  db: Db,
  input: { question: typeof sme_questions.$inferSelect; verdict: Verdict; person_id: string; now: Date; expert_document_id?: string | null; gate_choices?: Record<string, string> | null },
): Array<{ gate_id: string; to: "pass" | "unresolved" }> {
  const q = input.question;
  // D-402: the choices go with a "We meet this" only; the caller checked them against the question's lists.
  const gate_choices = input.verdict === "meets" && input.gate_choices && Object.keys(input.gate_choices).length ? input.gate_choices : null;
  db.update(sme_questions).set({ verdict: input.verdict, verdict_at: input.now.toISOString(), gate_choices }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  const gates = gatesOfQuestion(db, q.sme_question_id);
  recordEvent(db, {
    correlation_id: `sme-${q.sme_question_id}`,
    rfp_id: q.rfp_id,
    event_type: "sme_question.verdict_recorded",
    actor_type: "user",
    actor_id: input.person_id,
    previous_state: q.verdict ?? "none",
    new_state: input.verdict,
    reason: null,
    related_object_type: "sme_question",
    related_object_id: q.sme_question_id,
    metadata: { via: "review_link", gate_ids: gates?.gate_ids ?? [], ...(gate_choices ? { gate_choices } : {}), ...(input.expert_document_id ? { expert_document_id: input.expert_document_id } : {}) },
  });
  return gates ? settleGates(db, q.rfp_id, gates.gate_ids, input.person_id) : [];
}
