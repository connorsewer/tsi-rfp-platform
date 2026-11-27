import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { appendEvent } from "@/lib/actions/events";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { departments, fact_requests, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";

/**
 * D-194 3e. A fact someone heard, proposed where it bites: on a gate that reads unmet for lack of
 * TSI evidence. The gate assessor trusts only the registry for what TSI holds, so a capability
 * nobody registered reads as unmet. The proposal is a `fact_requests` row in its "new fact" form:
 * the fact's id is minted up front (`NEW_FACT_PREFIX`), and no registry row exists until a super
 * admin adds it on Facts. Nothing becomes a fact, and no gate changes, until then.
 *
 * The form asks what holds it (TSI, a TSI platform or system, or a vendor or partner), and the
 * fact keeps that in its words, so a vendor's authorization is never read as TSI's.
 */

export const NEW_FACT_PREFIX = "new-";
export const PROPOSED = "fact.new_proposed";
export const WITHDRAWN = "fact.new_withdrawn";
export const STATEMENT_MAX = 300;
export const SAID_BY_MAX = 200;

export const HOLDERS = ["tsi", "platform", "vendor"] as const;
export type Holder = (typeof HOLDERS)[number];
export const HOLDER_WORDS: Record<Holder, string> = { tsi: "TSI", platform: "A TSI platform or system", vendor: "A vendor or partner" };
/** How the registry keeps the holder in the fact's value, so the gate assessor reads whose it is. Facts reads the same words. */
export const HELD_BY: Record<Holder, string> = { tsi: "Held by TSI", platform: "Held by a TSI platform or system, not TSI as a company", vendor: "Held by a vendor or partner, not TSI" };

/** Row categories whose evidence is something TSI holds (a certificate, a policy, a licence), not the buyer's terms. */
const HELD_CATEGORIES = new Set(["certification", "insurance", "licensing", "security", "compliance", "privacy", "auditing"]);

export const isNewFactId = (fact_id: string) => fact_id.startsWith(NEW_FACT_PREFIX);

/**
 * A gate a person can answer with a fact: a held-evidence gate the system can't read as met, and nobody has decided.
 * D-578: held evidence is read from the row's category (a person's Edit counts), never the gate's own category, so a
 * gate Signet suggested and one a person made on the same row are treated the same.
 */
export function proposable(g: Pick<typeof requirement_gates.$inferSelect, "system_classification" | "final_disposition">, rowCategory: string): boolean {
  return HELD_CATEGORIES.has(rowCategory.toLowerCase()) && (g.system_classification === "unresolved" || g.system_classification === "likely_fail_candidate") && g.final_disposition === "unresolved";
}

/** A proposal still waiting on a super admin, as the gate it was made on shows it. */
export interface OpenProposal {
  statement: string;
  by: string;
  at: string;
}

/** The open proposals on an RFP, by the gate they were made on. A gate with one offers no second until it's decided. */
export function openProposalsByGate(db: Db, rfp_id: string): Map<string, OpenProposal> {
  const open = new Map(
    db
      .select({ request_id: fact_requests.request_id, statement: fact_requests.value_text, by: fact_requests.requested_by, at: fact_requests.requested_at })
      .from(fact_requests)
      .where(and(eq(fact_requests.rfp_id, rfp_id), eq(fact_requests.status, "open")))
      .all()
      .map((r) => [r.request_id, r] as const),
  );
  const out = new Map<string, OpenProposal>();
  if (!open.size) return out;
  const events = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, PROPOSED)))
    .all();
  for (const e of events) {
    const m = (e.metadata ?? {}) as { request_id?: unknown; gate_id?: unknown };
    const r = typeof m.request_id === "string" ? open.get(m.request_id) : undefined;
    if (r && typeof m.gate_id === "string") out.set(m.gate_id, { statement: r.statement, by: r.by, at: r.at });
  }
  return out;
}

export interface ProposeInput {
  rfp_id: string;
  gate_id: string;
  statement: string;
  holder: Holder;
  said_by?: string | null;
}

export type ProposeResult = { ok: true; request_id: string; fact_id: string } | { ok: false; message: string };

function gateOn(db: Db, rfp_id: string, gate_id: string) {
  const g = db.select().from(requirement_gates).where(and(eq(requirement_gates.gate_id, gate_id), eq(requirement_gates.rfp_id, rfp_id))).get();
  if (!g) return null;
  const req = db.select({ label: requirements.source_label, ordinal: requirements.ordinal, category: requirements.category }).from(requirements).where(eq(requirements.requirement_id, g.requirement_id)).get();
  return { gate: g, category: req?.category ?? "", label: req?.label ?? (req ? `row ${req.ordinal + 1}` : null) };
}

/** Why the act refuses, in the person's words, or null when it can go ahead. Read by the run and its preview alike. */
export function proposeRefusal(db: Db, i: ProposeInput): string | null {
  const found = gateOn(db, i.rfp_id, i.gate_id);
  if (!found) return "That gate is not on this RFP.";
  if (!proposable(found.gate, found.category)) return "Facts are proposed on a gate about something TSI holds (a certification, insurance, a licence, a security or compliance control) that the system cannot read as met and nobody has decided.";
  if (openProposalsByGate(db, i.rfp_id).has(i.gate_id)) return "A fact proposed on this gate is already waiting for a super admin on Facts.";
  const statement = i.statement.trim();
  if (!statement) return "Say what is true first.";
  if (statement.length > STATEMENT_MAX) return `Keep what is true under ${STATEMENT_MAX} characters.`;
  if ((i.said_by ?? "").trim().length > SAID_BY_MAX) return `Keep who said so under ${SAID_BY_MAX} characters.`;
  const open = db
    .select({ id: fact_requests.request_id })
    .from(fact_requests)
    .where(and(eq(fact_requests.status, "open"), eq(fact_requests.value_text, statement)))
    .all();
  if (open.length) return "That fact is already waiting for a super admin to confirm it on Facts.";
  return null;
}

/** Where the proposal came from, kept as the request's reason and, once added, as the fact's note. */
function whereWords(db: Db, i: ProposeInput, label: string | null): string {
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get()?.name ?? "an RFP";
  const said = i.said_by?.trim();
  return `Proposed on ${rfp}${label ? `, gate ${label}` : ""}. Holds it: ${HOLDER_WORDS[i.holder]}.${said ? ` Who said so: ${said}.` : ""}`;
}

/** The proposal: a request for a new fact, and the event that says who asked and what holds it. */
export function proposeFact(db: Db, principal: Principal, i: ProposeInput): ProposeResult {
  const why = proposeRefusal(db, i);
  if (why) return { ok: false, message: why };
  const found = gateOn(db, i.rfp_id, i.gate_id)!;
  const statement = i.statement.trim();
  const request_id = randomUUID();
  const fact_id = `${NEW_FACT_PREFIX}${randomUUID()}`;
  const reason = whereWords(db, i, found.label);
  db.transaction((tx) => {
    tx.insert(fact_requests).values({ request_id, fact_id, value_text: statement, reason, rfp_id: i.rfp_id, requested_by: principal.actor_id }).run();
    appendEvent(tx, principal, {
      rfp_id: i.rfp_id,
      event_type: PROPOSED,
      related_object_type: "fact",
      related_object_id: fact_id,
      reason,
      metadata: { request_id, statement, holder: i.holder, said_by: i.said_by?.trim() || null, gate_id: i.gate_id },
    });
  });
  return { ok: true, request_id, fact_id };
}

/** A gate proposal (D-194 3e): what holds it, from the proposal's event. */
export interface GateProposal {
  kind: "gate";
  holder: Holder;
  said_by: string | null;
}

/** D-513. A fact read in TSI's sent bids, asked of the department that keeps it: its name and the department, from the request. */
export interface QuestionProposal {
  kind: "question";
  label: string;
  department_id: string | null;
  /** The department's name, or null when the request names none or it is gone. */
  department: string | null;
}

/** What a new-fact request is: a gate proposal or a question. Each caller handles both; a question never takes the gate path. */
export type Proposal = GateProposal | QuestionProposal;

/**
 * The proposal behind a new-fact request. Null for a request on an existing fact. A question (D-513) reads from its
 * request row. A gate proposal whose event is gone or names no known holder refuses (`proposal_holder_missing`): what
 * holds it is never guessed, so a vendor's authorization can't be added as TSI's.
 */
export function proposalOf(db: Db, fact_id: string): Proposal | ActionRefusal | null {
  if (!isNewFactId(fact_id)) return null;
  const q = db
    .select({ label: fact_requests.label, department_id: fact_requests.department_id, department: departments.name })
    .from(fact_requests)
    .leftJoin(departments, eq(departments.department_id, fact_requests.department_id))
    .where(and(eq(fact_requests.fact_id, fact_id), eq(fact_requests.origin, "question")))
    .get();
  if (q) return { kind: "question", label: q.label ?? "", department_id: q.department_id, department: q.department };
  const e = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, PROPOSED), eq(workflow_events.related_object_id, fact_id)))
    .get();
  const m = (e?.metadata ?? {}) as { holder?: unknown; said_by?: unknown };
  if (!(HOLDERS as readonly unknown[]).includes(m.holder)) return refusal("proposal_holder_missing");
  return { kind: "gate", holder: m.holder as Holder, said_by: typeof m.said_by === "string" ? m.said_by : null };
}

/** The registry row a confirmed proposal becomes: the person's words as its name, and whose it is as its value. */
export function newFactRow(statement: string, holder: Holder): { label: string; value_text: string } {
  return { label: statement.replace(/\.$/, ""), value_text: HELD_BY[holder] };
}

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as { request_id?: unknown };

/** Undo this turn takes a proposal back while nobody has answered it: the request goes, and its withdrawal is appended. */
export const withdrawProposal: Reverser = (db, e, by) => {
  const request_id = typeof meta(e).request_id === "string" ? (meta(e).request_id as string) : null;
  const r = request_id ? db.select().from(fact_requests).where(eq(fact_requests.request_id, request_id)).get() : undefined;
  if (!r) return { ok: false, why: "That proposal is gone." };
  if (r.status !== "open") return { ok: false, why: "A super admin has already answered that proposal, so it stays as they left it." };
  db.transaction((tx) => {
    // The request Ask made goes again, unanswered; the pair of events keeps that it was proposed and withdrawn.
    tx.delete(fact_requests).where(eq(fact_requests.request_id, r.request_id)).run();
    appendEvent(tx, by.principal, {
      rfp_id: e.rfp_id,
      event_type: WITHDRAWN,
      reason: UNDID,
      related_object_type: "fact",
      related_object_id: r.fact_id,
      metadata: { request_id: r.request_id, statement: r.value_text, ...reverses(e, by) },
    });
  });
  return { ok: true };
};

export const PROPOSE_REVERSERS = { [PROPOSED]: withdrawProposal } satisfies Record<string, Reverser>;
