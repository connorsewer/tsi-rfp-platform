import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, people, requirements, workflow_events } from "@/lib/domain/schema";
import type { EventActor } from "@/lib/review/states";
import { coverFor, rfpLob, type SubjectCover } from "@/lib/people/directory";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { outlineFor } from "./answers";
import type { Tx } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/domain/events";
import { closedRefusal } from "@/lib/draft/draft";
import { inDocumentOrder } from "@/lib/extract/outline";
import { OWNABLE_KINDS } from "./ownable";
import { gateFollowsOwner } from "@/lib/extract/gate-mark";

/**
 * Requirement owners (Nikki's assignment stage). `requirements.proposed_domain_owner_id` says who
 * writes each question and, on an instruction, who confirms TSI can comply (D-205); this module is
 * its only writer. Every change is one
 * `requirement.owner_assigned` event naming the actor and both owners, and a batch shares
 * one correlation id so the timeline reads it as one act.
 */

export type OwnerScope =
  | { kind: "questions"; requirement_ids: string[] }
  /** A section as the Answers list groups it ("Section 4"). */
  | { kind: "section"; section: string }
  | { kind: "unassigned" }
  /** Every question, owned or not: one writer takes the whole RFP. */
  | { kind: "all" }
  /** D-205: rows picked on Triage's Requirements, questions and instructions alike. */
  | { kind: "rows"; requirement_ids: string[] };

export type AssignOwnersResult =
  | { ok: true; changed: number; unchanged: number; correlation_id: string }
  | { ok: false; error: string };

type Question = typeof requirements.$inferSelect;

function questionsOf(db: Db, rfp_id: string): Question[] {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
}

/** The rows a scope names, in the order the RFP asks them. Only `rows` reaches past the questions. */
export function questionsInScope(db: Db, rfp_id: string, scope: OwnerScope): Question[] {
  if (scope.kind === "rows") {
    const wanted = new Set(scope.requirement_ids);
    return inDocumentOrder(db, rfp_id).filter((r) => wanted.has(r.requirement_id) && OWNABLE_KINDS.includes(r.kind));
  }
  const all = questionsOf(db, rfp_id);
  if (scope.kind === "section") {
    const { section } = outlineFor(db, rfp_id);
    return all.filter((q) => section(q) === scope.section);
  }
  if (scope.kind === "unassigned") return all.filter((q) => !q.proposed_domain_owner_id);
  if (scope.kind === "all") return all;
  const wanted = new Set(scope.requirement_ids);
  return all.filter((q) => wanted.has(q.requirement_id));
}

/**
 * D-302 (Connor 10-26): a question's Writer is on the writing team, the accounts that write
 * (writers and super admins). Experts are asked through the expert acts, never made a question's
 * Writer. An instruction's person confirms TSI can comply, so anyone can be that.
 */
export function writingTeam(db: Db): { id: string; name: string; department: string | null }[] {
  return db
    .select({ id: people.person_id, name: people.name, department: people.department })
    .from(people)
    .innerJoin(accounts, eq(accounts.person_id, people.person_id))
    .where(and(inArray(accounts.role, ["writer", "super_admin"]), isNull(accounts.turned_off_at)))
    .orderBy(asc(people.name))
    .all();
}

/** Why `owner_id` can't be the Writer of these rows, or null. The person making the change is always on the team. */
export function writerRefusal(db: Db, owner_id: string | null, actor_id: string, rows: { kind: string }[]): string | null {
  if (!owner_id || owner_id === actor_id || !rows.some((r) => r.kind === "question")) return null;
  // A writer named by their actor id ("joanna.neal") is on the team too.
  const team = db
    .select({ id: accounts.person_id, actor: accounts.actor_id })
    .from(accounts)
    .where(and(inArray(accounts.role, ["writer", "super_admin"]), isNull(accounts.turned_off_at)))
    .all();
  if (team.some((a) => a.id === owner_id || a.actor === owner_id)) return null;
  return "Only the writing team writes questions. Ask that person as an expert instead.";
}

const correlationId = () => `owners-${randomUUID()}`;

function writeChange(
  db: Db | Tx,
  q: Question,
  owner_id: string | null,
  ctx: { actor_id: string; actor_type?: EventActor["actor_type"]; reason: string | null; correlation_id: string; batch_size: number; metadata?: Record<string, unknown> },
) {
  db.update(requirements).set({ proposed_domain_owner_id: owner_id }).where(eq(requirements.requirement_id, q.requirement_id)).run();
  recordEvent(db, {
    correlation_id: ctx.correlation_id,
    rfp_id: q.rfp_id,
    event_type: "requirement.owner_assigned",
    actor_type: ctx.actor_type ?? "user",
    actor_id: ctx.actor_id,
    previous_state: q.proposed_domain_owner_id ?? null,
    new_state: owner_id,
    reason: ctx.reason,
    related_object_type: "requirement",
    related_object_id: q.requirement_id,
    metadata: {
      previous_owner_id: q.proposed_domain_owner_id ?? null,
      owner_id,
      source_label: q.source_label,
      batch_size: ctx.batch_size,
      rule: "manual",
      ...ctx.metadata,
    },
  });
  // D-209: an instruction routed to someone becomes a gate they confirm.
  gateFollowsOwner(db, q, owner_id, { actor_id: ctx.actor_id, correlation_id: ctx.correlation_id, actor_type: ctx.actor_type === "integration" ? "integration" : "user" });
}

/**
 * Undo for one assign: each question the batch changed goes back to its previous owner, unless
 * someone has changed it again since. The reversal is its own batch on the record.
 */
export function undoOwnerBatch(db: Db, input: { rfp_id: string; correlation_id: string; actor_id: string }): AssignOwnersResult {
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, error: closed };
  const done = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.correlation_id), eq(workflow_events.event_type, "requirement.owner_assigned")))
    .all();
  if (done.length === 0) return { ok: false, error: "There is nothing to undo." };
  const now = new Map(inDocumentOrder(db, input.rfp_id).map((q) => [q.requirement_id, q] as const));
  const back = done.flatMap((e) => {
    const q = e.related_object_id ? now.get(e.related_object_id) : undefined;
    return q && (q.proposed_domain_owner_id ?? null) === (e.new_state ?? null) ? [{ q, owner_id: e.previous_state ?? null }] : [];
  });
  if (back.length === 0) return { ok: false, error: "Those questions have changed since, so there is nothing to undo." };
  const correlation_id = correlationId();
  db.transaction((tx) => {
    for (const { q, owner_id } of back)
      writeChange(tx, q, owner_id, { actor_id: input.actor_id, reason: null, correlation_id, batch_size: back.length, metadata: { rule: "undo", undoes: input.correlation_id } });
  });
  return { ok: true, changed: back.length, unchanged: done.length - back.length, correlation_id };
}

/**
 * A person names who writes these questions, or clears the owner (`owner_id: null`).
 * The owner is someone in the people roster, or the actor taking the questions themself.
 * Questions that already have that owner are left alone and counted.
 */
export function assignQuestionOwners(
  db: Db,
  input: { rfp_id: string; scope: OwnerScope; owner_id: string | null; actor_id: string; reason?: string } & EventActor,
): AssignOwnersResult {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const owner_id = input.owner_id?.trim() || null;
  if (owner_id && owner_id !== actor_id && !db.select({ id: people.person_id }).from(people).where(eq(people.person_id, owner_id)).get()) {
    return { ok: false, error: "That person is not in the roster." };
  }
  const picked = input.scope.kind === "questions" || input.scope.kind === "rows" ? input.scope.requirement_ids : null;
  const noun = input.scope.kind === "rows" ? "requirement" : "question";
  if (picked && picked.length === 0) return { ok: false, error: `Choose at least one ${noun}.` };
  // A closed RFP takes no more work (agents refuse it already, the buttons did not).
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, error: closed };

  const questions = questionsInScope(db, input.rfp_id, input.scope);
  if (picked && questions.length !== new Set(picked).size) {
    return { ok: false, error: input.scope.kind === "rows" ? "Only questions and instructions on this RFP take an owner." : "One of those is not a question on this RFP." };
  }
  if (questions.length === 0) {
    return { ok: false, error: input.scope.kind === "unassigned" ? "Every question already has an owner." : "No questions in that group." };
  }
  const changing = questions.filter((q) => (q.proposed_domain_owner_id ?? null) !== owner_id);
  const notWriter = writerRefusal(db, owner_id, actor_id, changing);
  if (notWriter) return { ok: false, error: notWriter };
  if (changing.length === 0) {
    return { ok: false, error: owner_id ? `${questions.length === 1 ? `That ${noun} already has` : `Those ${noun}s already have`} that owner.` : "Nothing to clear. No owner is set." };
  }

  const correlation_id = input.correlation_id ?? correlationId();
  const reason = input.reason?.trim() || null;
  db.transaction((tx) => {
    for (const q of changing) writeChange(tx, q, owner_id, { actor_id, actor_type: input.actor_type, reason, correlation_id, batch_size: changing.length });
  });
  return { ok: true, changed: changing.length, unchanged: questions.length - changing.length, correlation_id };
}

/**
 * The domains a question belongs to, most specific first: its category through the content
 * taxonomy's keyword table, then its own wording through the same table when the category
 * names no domain (privacy, experience, operations).
 */
export function questionDomains(q: Pick<Question, "category" | "requirement_text">): string[] {
  const byCategory = domainTagsFor("", q.category.replace(/_/g, " "));
  return byCategory.length > 0 ? byCategory : domainTagsFor("", q.requirement_text);
}

/**
 * D-022. Who covers a question's subject area: the first of its domains with anyone on file,
 * for the RFP's line of business. Write shows it as one line under the owner.
 */
export function questionCover(db: Db, q: Pick<Question, "rfp_id" | "category" | "requirement_text">, now: Date = new Date()): SubjectCover | null {
  return coverLookup(db, q.rfp_id, now)(q);
}

/** `questionCover` for every question on one RFP: the line of business read once, each domain's cover once. */
export function coverLookup(db: Db, rfp_id: string, now: Date = new Date()): (q: Pick<Question, "category" | "requirement_text">) => SubjectCover | null {
  let lob: string | null | undefined;
  const covers = new Map<string, SubjectCover>();
  const cover = (domain: string) => {
    let c = covers.get(domain);
    if (!c) {
      lob ??= rfpLob(db, rfp_id);
      c = coverFor(db, domain, { lob, now });
      covers.set(domain, c);
    }
    return c;
  };
  return (q) => {
    for (const domain of questionDomains(q)) {
      const c = cover(domain);
      if (c.why !== "none") return c;
    }
    return null;
  };
}

/** The owner-assignment events of one batch, for tests and the timeline. */
export function ownerEvents(db: Db, correlation_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, correlation_id), eq(workflow_events.event_type, "requirement.owner_assigned")))
    .orderBy(asc(workflow_events.sequence))
    .all();
}
