import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { AGENT_REQUEST_KIND } from "@/lib/domain/enums";
import { agent_requests, content_items, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { checkedVersions } from "@/lib/governance/run";
import { approveResponse } from "@/lib/review/states";
import { notPractice } from "@/lib/tour/practice-scope";

/**
 * D-079. An agent's ask for an act on the always-human list (AGENTS.md rule 12). The agent files
 * it; it shows in Today; a person does the act. For answers the person approves from the card
 * itself, each through approveResponse as that person. For the rest the card opens the page where
 * the person does it, and they close the request there.
 */

export type AgentRequestRow = typeof agent_requests.$inferSelect;
export type AgentRequestKind = (typeof AGENT_REQUEST_KIND)[number];

export const REQUEST_KIND_LABEL: Record<AgentRequestKind, string> = {
  approve_answers: "Approve answers",
  pursue_decision: "Record the pursue decision",
  tier_assignment: "Set the support tier",
  promote_to_trusted: "Promote library entries to trusted",
  send_review_link: "Send a review link",
  authorize_submission: "Authorize the submission",
  other: "Something only a person can do",
};

/** Where the person does the act. */
export function requestHref(r: Pick<AgentRequestRow, "kind" | "rfp_id" | "object_ids">): string {
  const rfp = r.rfp_id ? `/rfps/${r.rfp_id}` : null;
  switch (r.kind) {
    case "approve_answers":
    case "send_review_link":
      return rfp ? `${rfp}/drafting` : "/today";
    case "pursue_decision":
      return rfp ? `${rfp}/decision` : "/today";
    case "tier_assignment":
      return rfp ? `${rfp}/plan#confirm-h` : "/today";
    case "authorize_submission":
      return rfp ? `${rfp}/submission` : "/today";
    case "promote_to_trusted":
      return r.object_ids.length === 1 ? `/content/${r.object_ids[0]}` : "/content/review";
    default:
      return rfp ?? "/today";
  }
}

/** The page the card opens, named as the app names it ("Open Decide"). */
export const REQUEST_STAGE: Record<AgentRequestKind, string> = {
  approve_answers: "Write",
  send_review_link: "Write",
  pursue_decision: "Decide",
  tier_assignment: "Plan & assign",
  authorize_submission: "Submit",
  promote_to_trusted: "Library",
  other: "RFP",
};

function event(db: Db, row: AgentRequestRow, event_type: "agent_request.created" | "agent_request.decided", actor_type: "user" | "integration", actor_id: string, metadata: Record<string, unknown>) {
  db.insert(workflow_events)
    .values({
      correlation_id: `agent-request-${row.request_id}`,
      rfp_id: row.rfp_id,
      event_type,
      actor_type,
      actor_id,
      new_state: row.status,
      related_object_type: "agent_request",
      related_object_id: row.request_id,
      metadata,
    })
    .run();
}

export interface FileRequestInput {
  agent_name: string;
  on_behalf_of: string;
  kind: AgentRequestKind;
  rfp_id?: string | null;
  object_ids?: string[];
  summary: string;
  rationale?: string | null;
}

export type FileRequestResult = { ok: true; request: AgentRequestRow; open_in_app: string } | { ok: false; error: string };

export const MAX_OPEN_REQUESTS_PER_AGENT = 20;
export const MAX_ANSWERS_PER_REQUEST = 100;

export function fileRequest(db: Db, input: FileRequestInput): FileRequestResult {
  const summary = input.summary.trim().slice(0, 200);
  if (!summary) return { ok: false, error: "Say in one line what you are asking the person to do." };
  const open = db.select({ id: agent_requests.request_id }).from(agent_requests).where(and(eq(agent_requests.agent_name, input.agent_name), eq(agent_requests.status, "open"))).all();
  if (open.length >= MAX_OPEN_REQUESTS_PER_AGENT) return { ok: false, error: `This agent already has ${open.length} open requests. Wait for a person to work through them.` };
  // D-132: agents never see a practice RFP, so they can't ask about one.
  if (input.rfp_id && !db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(and(eq(rfp_opportunities.rfp_id, input.rfp_id), notPractice(rfp_opportunities.rfp_id))).get()) {
    return { ok: false, error: `No RFP ${input.rfp_id}.` };
  }
  const object_ids = [...new Set(input.object_ids ?? [])];
  if (input.kind === "approve_answers") {
    if (!object_ids.length) return { ok: false, error: "List the answers (response_item_id) to approve." };
    if (object_ids.length > MAX_ANSWERS_PER_REQUEST) return { ok: false, error: `At most ${MAX_ANSWERS_PER_REQUEST} answers per request.` };
    const found = db.select({ id: response_items.response_item_id, rfp_id: response_items.rfp_id }).from(response_items).where(and(inArray(response_items.response_item_id, object_ids), notPractice(response_items.rfp_id))).all();
    if (found.length !== object_ids.length) return { ok: false, error: "Some of those answers don't exist." };
    if (input.rfp_id && found.some((f) => f.rfp_id !== input.rfp_id)) return { ok: false, error: "Every answer must belong to that RFP." };
  }
  if (input.kind === "promote_to_trusted" && object_ids.length) {
    const found = db.select({ id: content_items.content_item_id }).from(content_items).where(inArray(content_items.content_item_id, object_ids)).all();
    if (found.length !== object_ids.length) return { ok: false, error: "Some of those library entries don't exist." };
  }
  const row = db
    .insert(agent_requests)
    .values({
      agent_name: input.agent_name,
      on_behalf_of: input.on_behalf_of,
      kind: input.kind,
      rfp_id: input.rfp_id ?? (input.kind === "approve_answers" ? rfpOfAnswer(db, object_ids[0]) : null),
      object_ids,
      summary,
      rationale: input.rationale?.trim().slice(0, 2000) || null,
    })
    .returning()
    .get();
  event(db, row, "agent_request.created", "integration", `agent.${input.agent_name}`, { kind: row.kind, objects: object_ids.length });
  return { ok: true, request: row, open_in_app: requestHref(row) };
}

function rfpOfAnswer(db: Db, response_item_id: string | undefined): string | null {
  if (!response_item_id) return null;
  return db.select({ rfp_id: response_items.rfp_id }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get()?.rfp_id ?? null;
}

/** What the agent reads back when some answers were refused: which, and why. */
function skippedNote(skipped: Array<{ id: string; error: string }>): string | null {
  if (!skipped.length) return null;
  return `Not approved: ${skipped.map((s) => `${s.id} (${s.error})`).join("; ")}`.slice(0, 2000);
}

export function openRequests(db: Db): AgentRequestRow[] {
  return db.select().from(agent_requests).where(eq(agent_requests.status, "open")).orderBy(desc(agent_requests.created_at)).all();
}

export function requestsFor(db: Db, agent_name: string, limit = 50): AgentRequestRow[] {
  return db.select().from(agent_requests).where(eq(agent_requests.agent_name, agent_name)).orderBy(desc(agent_requests.created_at)).limit(limit).all();
}

export interface DecideInput {
  request_id: string;
  actor_id: string;
  decision: "approve" | "done" | "decline";
  /** approve_answers: approve only these (the rest stay unapproved). Defaults to all. */
  approve_ids?: string[];
  note?: string;
}

export type DecideResult = { ok: true; approved: number; skipped: Array<{ id: string; error: string }> } | { ok: false; error: string };

/**
 * A person closes a request. "approve" works only for answers: each approval goes through
 * approveResponse as this person, with its own guards (a stale or flagged answer is refused and
 * reported). "done" says the person did the act on its own page; "decline" says no.
 */
export function decideRequest(db: Db, input: DecideInput, now = new Date()): DecideResult {
  const row = db.select().from(agent_requests).where(eq(agent_requests.request_id, input.request_id)).get();
  if (!row) return { ok: false, error: "That request is gone." };
  if (row.status !== "open") return { ok: false, error: "That request is already closed." };
  const actor_id = input.actor_id.trim();
  if (!actor_id || actor_id.startsWith("agent.")) return { ok: false, error: "Only a person can close an agent's request." };
  if (input.decision === "approve" && row.kind !== "approve_answers") return { ok: false, error: "Do this one on its page, then mark it done." };

  let approved = 0;
  const skipped: Array<{ id: string; error: string }> = [];
  if (input.decision === "approve") {
    const wanted = new Set(input.approve_ids ?? row.object_ids);
    const ids = row.object_ids.filter((i) => wanted.has(i));
    // AI plan phase 1: the same rule as the Approve button. A version the checks haven't read waits.
    const checked = checkedVersions(db, ids);
    for (const id of ids) {
      if (!checked.has(id)) {
        skipped.push({ id, error: "The checks haven't read this version yet." });
        continue;
      }
      const r = approveResponse(db, { response_item_id: id, actor_id, note: `Approved from ${row.agent_name}'s request` });
      if (r.ok) approved++;
      else skipped.push({ id, error: r.error });
    }
  }
  const status = input.decision === "decline" ? "declined" : "done";
  const closed = db
    .update(agent_requests)
    .set({ status, decided_by: actor_id, decided_at: now.toISOString(), decision_note: input.note?.trim() || skippedNote(skipped) })
    .where(eq(agent_requests.request_id, row.request_id))
    .returning()
    .get();
  event(db, closed, "agent_request.decided", "user", actor_id, { decision: input.decision, approved, skipped: skipped.length });
  return { ok: true, approved, skipped };
}

/** Open requests as the Today and Settings cards show them. */
export function openRequestViews(db: Db) {
  const rows = openRequests(db);
  const ids = [...new Set(rows.map((r) => r.rfp_id).filter((x): x is string => !!x))];
  const names = new Map(
    ids.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all().map((r) => [r.id, r.name] as const) : [],
  );
  return rows.map((r) => ({
    request_id: r.request_id,
    agent_name: r.agent_name,
    on_behalf_of: r.on_behalf_of,
    rfp_id: r.rfp_id,
    kind: r.kind,
    kind_label: REQUEST_KIND_LABEL[r.kind],
    summary: r.summary,
    rationale: r.rationale,
    objects: r.object_ids.length,
    rfp_name: r.rfp_id ? (names.get(r.rfp_id) ?? null) : null,
    href: requestHref(r),
    created_at: r.created_at,
  }));
}
