import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { txDb } from "@/lib/domain/tx";
import { departments, department_members, fact_requests, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { readCertificationSet } from "@/lib/governance/certifications-fact";
import { NEW_FACT_PREFIX } from "./propose";
import { FACT_REQUEST_DECIDED } from "./request-undo";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";

/**
 * D-513. Facts read in TSI's sent bids, each asked once of the department that keeps it.
 *
 * A question is a `fact_requests` row in the new-fact form (`origin` "question"): its name, a suggested value, and the
 * department it is for. Nothing reaches a draft until a person answers it on Facts (or presses Ask's card): the answer
 * makes a registry fact with the value they give, kept by them and checked today (`decideFactRequest`). The department
 * only routes the question; anyone who edits may answer it (D-536).
 *
 * What a question shows besides (in how many bids it was seen, whether the bids disagree, the values seen) rides on its
 * `fact.question_loaded` event and is read for every open question in one query.
 *
 * The certification check reads the suggested value at load and the answered value at answer time. It flags and never
 * refuses: "TSI does not hold HITRUST" is a true fact a keeper may want to add.
 */

export const QUESTION_LOADED = "fact.question_loaded";

/** The most values seen a question keeps, newest first. */
export const SEEN_MAX = 8;

/** What a question shows beside its name and value, from its load event. */
export interface QuestionDetails {
  bids: number;
  differ: boolean;
  why: string | null;
  seen: string[];
}

/** The certification check on a value, as one line a person reads beside "Add as a fact", or null when nothing is flagged. */
export function questionFlag(db: Db, value: string): string | null {
  const flags = certificationCheck(value, readCertificationSet(db)).filter((f) => f.verdict === "blocked" || f.verdict === "red");
  return flags.length ? flags.map((f) => f.detail).join(" ") : null;
}

/** Each question's details, by its fact id, in one read. */
export function questionDetails(db: Db, fact_ids: readonly string[]): Map<string, QuestionDetails> {
  const out = new Map<string, QuestionDetails>();
  if (!fact_ids.length) return out;
  const rows = db
    .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, QUESTION_LOADED), inArray(workflow_events.related_object_id, [...fact_ids])))
    .all();
  for (const r of rows) {
    if (!r.id) continue;
    const m = (r.metadata ?? {}) as { bids?: unknown; differ?: unknown; why?: unknown; seen?: unknown };
    out.set(r.id, {
      bids: typeof m.bids === "number" ? m.bids : 0,
      differ: m.differ === true,
      why: typeof m.why === "string" && m.why.trim() ? m.why : null,
      seen: Array.isArray(m.seen) ? m.seen.filter((s): s is string => typeof s === "string").slice(0, SEEN_MAX) : [],
    });
  }
  return out;
}

/** One question to load: a fact read in sent bids, for one department. */
export interface QuestionInput {
  /** The department's key (finance, hr, compliance, it, other). */
  department_key: string;
  label: string;
  value_text: string;
  bids: number;
  differ: boolean;
  why: string | null;
  seen: string[];
  /** Other names the same fact went by, folded into this question. */
  also: string[];
}

export type QuestionSkip = "already_a_fact" | "open" | "answered_before" | "dismissed_before";
export const SKIP_WORDS: Record<QuestionSkip, string> = {
  already_a_fact: "already a fact",
  open: "open",
  answered_before: "answered before",
  dismissed_before: "dismissed before",
};

export interface QuestionPlan {
  load: Array<QuestionInput & { department_id: string; department: string; flag: string | null }>;
  skipped: Array<{ label: string; why: QuestionSkip }>;
  /** Each department a question goes to, with who is in it now. */
  departments: Array<{ key: string; name: string; questions: number; members: string[] }>;
}

export type QuestionPlanResult = { ok: true; plan: QuestionPlan } | { ok: false; message: string };

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Rows with the same name become one question, wherever they were listed: the department with the most bids keeps it,
 * and the other names and departments ride along. Read without writing.
 */
export function planQuestions(db: Db, rows: readonly QuestionInput[]): QuestionPlanResult {
  const depts = db.select().from(departments).all();
  const byKey = new Map(depts.filter((d) => d.key && !d.archived_at).map((d) => [d.key!, d] as const));
  const missing = [...new Set(rows.map((r) => r.department_key).filter((k) => !byKey.has(k)))];
  if (missing.length) return { ok: false, message: `No active department with the key ${missing.join(", ")}. Add it on People first.` };

  const folded = new Map<string, QuestionInput>();
  for (const r of rows) {
    const label = r.label.trim();
    if (!label) continue;
    const k = norm(label);
    const was = folded.get(k);
    if (!was) {
      folded.set(k, { ...r, label, also: [...r.also] });
      continue;
    }
    const keep = r.bids > was.bids ? { ...r, label } : was;
    const other = keep === was ? r : was;
    folded.set(k, { ...keep, bids: Math.max(was.bids, r.bids), differ: was.differ || r.differ, also: [...new Set([...was.also, ...r.also, ...(other.department_key !== keep.department_key ? [`${other.label} (${other.department_key})`] : [])])] });
  }

  const facts = new Set(db.select({ label: facts_registry.label }).from(facts_registry).all().map((f) => norm(f.label)));
  const asked = new Map<string, QuestionSkip>();
  for (const q of db.select({ label: fact_requests.label, status: fact_requests.status }).from(fact_requests).where(eq(fact_requests.origin, "question")).all()) {
    if (!q.label) continue;
    // An open question outranks an answer or dismissal of the same name: it is the one a person still sees.
    const why: QuestionSkip = q.status === "open" ? "open" : q.status === "applied" ? "answered_before" : "dismissed_before";
    if (asked.get(norm(q.label)) !== "open") asked.set(norm(q.label), why);
  }

  const load: QuestionPlan["load"] = [];
  const skipped: QuestionPlan["skipped"] = [];
  for (const q of folded.values()) {
    const k = norm(q.label);
    const why: QuestionSkip | undefined = facts.has(k) ? "already_a_fact" : asked.get(k);
    if (why) {
      skipped.push({ label: q.label, why });
      continue;
    }
    const d = byKey.get(q.department_key)!;
    load.push({ ...q, department_id: d.department_id, department: d.name, flag: q.value_text.trim() ? questionFlag(db, q.value_text) : null });
  }

  const members = db
    .select({ department_id: department_members.department_id, name: people.name, removed: department_members.removed_at })
    .from(department_members)
    .innerJoin(people, eq(people.person_id, department_members.person_id))
    .all()
    .filter((m) => !m.removed);
  const keys = [...new Set(load.map((q) => q.department_key))];
  return {
    ok: true,
    plan: {
      load,
      skipped,
      departments: keys.map((key) => {
        const d = byKey.get(key)!;
        return { key, name: d.name, questions: load.filter((q) => q.department_key === key).length, members: members.filter((m) => m.department_id === d.department_id).map((m) => m.name) };
      }),
    },
  };
}

/** Writes a plan's questions, all or none, each with its load event. Returns how many it wrote. */
export function loadQuestions(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, plan: QuestionPlan): number {
  const batch = principal.correlation_id || randomUUID();
  db.transaction((t) => {
    const tx = txDb(t);
    for (const q of plan.load) {
      const request_id = randomUUID();
      const fact_id = `${NEW_FACT_PREFIX}${randomUUID()}`;
      const reason = `Seen in ${q.bids} sent ${q.bids === 1 ? "bid" : "bids"}.`;
      tx.insert(fact_requests)
        .values({ request_id, fact_id, value_text: q.value_text.trim(), reason, rfp_id: null, requested_by: principal.actor_id, origin: "question", label: q.label, department_id: q.department_id })
        .run();
      appendEvent(tx, { ...principal, correlation_id: batch }, {
        event_type: QUESTION_LOADED,
        related_object_type: "fact",
        related_object_id: fact_id,
        reason,
        metadata: { request_id, label: q.label, department: q.department_key, bids: q.bids, differ: q.differ, why: q.why, seen: q.seen.slice(0, SEEN_MAX), also: q.also, flag: q.flag, batch },
      });
    }
  });
  return plan.load.length;
}

/** A question someone closed as "Not a fact we keep", with the answer's batch so Undo opens it again from the list. */
export interface ClosedQuestion {
  request_id: string;
  label: string;
  department: string | null;
  /** Who closed it, by name. */
  closed_by: string;
  decided_at: string | null;
  /** The closing answer's correlation, for `fact_request_undo`; null when the event is missing and Undo cannot run. */
  batch: string | null;
}

/**
 * Questions closed as "Not a fact we keep", newest first, so a closing has a way back after its toast is gone (D-513,
 * "Undo anywhere"). Each carries the batch of its newest answer, which is the one Undo takes back.
 */
export function closedQuestions(db: Db): ClosedQuestion[] {
  const rows = db
    .select({ request_id: fact_requests.request_id, label: fact_requests.label, department: departments.name, decided_by: fact_requests.decided_by, decided_at: fact_requests.decided_at })
    .from(fact_requests)
    .leftJoin(departments, eq(departments.department_id, fact_requests.department_id))
    .where(and(eq(fact_requests.origin, "question"), eq(fact_requests.status, "dismissed")))
    .all();
  if (!rows.length) return [];
  const ids = new Set(rows.map((r) => r.request_id));
  const names = peopleNames(db);
  const batch = new Map<string, { at: number; batch: string | null }>();
  for (const e of db
    .select({ metadata: workflow_events.metadata, correlation_id: workflow_events.correlation_id, at: workflow_events.sequence })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, FACT_REQUEST_DECIDED))
    .all()) {
    const id = (e.metadata as { request_id?: unknown } | null)?.request_id;
    if (typeof id !== "string" || !ids.has(id)) continue;
    const was = batch.get(id);
    if (!was || e.at >= was.at) batch.set(id, { at: e.at, batch: e.correlation_id });
  }
  return rows
    .map(({ decided_by, ...r }) => ({ ...r, label: r.label ?? "A question", closed_by: actorName(decided_by, names), batch: batch.get(r.request_id)?.batch ?? null }))
    .sort((a, b) => (b.decided_at ?? "").localeCompare(a.decided_at ?? ""));
}
