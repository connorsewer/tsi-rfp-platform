import { and, desc, eq, inArray } from "drizzle-orm";
import { landsOnPath } from "@/lib/actions/cards";
import { ACT_PAGE, actPageName, actPagePath } from "@/lib/actions/act-page";
import { checkAction, type ActionDef } from "@/lib/actions/define";
import { isActionRefusal } from "@/lib/actions/refusal";
import { REGISTRY } from "@/lib/actions/registry";
import type { Db } from "@/lib/domain/db";
import { AGENT_REQUEST_KIND } from "@/lib/domain/enums";
import { accounts, agent_requests, content_items, proposed_changes, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { checkedVersions } from "@/lib/governance/run";
import { closedRefusal } from "@/lib/draft/draft";
import { approveResponse } from "@/lib/review/states";
import { notPractice } from "@/lib/tour/practice-scope";
import { recordEvent } from "@/lib/domain/events";
import { signInOn } from "@/lib/shell/actor";
import { agentActsOn } from "./switch";

/**
 * D-079. An agent's ask for an act on the always-human list (AGENTS.md rule 12). The agent files
 * it; it shows in Today; a person does the act. For answers the person approves from the card
 * itself, each through approveResponse as that person. For the rest the card opens the page where
 * the person does it, and they close the request there.
 *
 * D-189: an act an agent may not run itself waits as a card (`./acts.ts`), filed here as an
 * `act` request for the person the key acted for when the card was made. Only that person presses
 * it, from Today, and the press runs the act as them; marking it done or declining it runs nothing.
 */

export type AgentRequestRow = typeof agent_requests.$inferSelect;
export type AgentRequestKind = (typeof AGENT_REQUEST_KIND)[number];

const REQUEST_KIND_LABEL: Record<AgentRequestKind, string> = {
  approve_answers: "Approve answers",
  pursue_decision: "Record the pursue decision",
  tier_assignment: "Set the support tier",
  promote_to_trusted: "Promote library entries to trusted",
  send_review_link: "Send a review link",
  authorize_submission: "Authorize the submission",
  other: "Something only a person can do",
  act: "An act to press",
};

/** Where the person does the act. */
function requestHref(r: Pick<AgentRequestRow, "kind" | "rfp_id" | "object_ids">): string {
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
  act: "RFP",
};

/** Today's line under an act request that can be pressed (D-189): what the press does, and that Decline runs nothing. */
export const ACT_REQUEST_HINT = "Pressing it runs it as you, charged to your week, and Decline leaves it without running anything.";

function event(db: Db, row: AgentRequestRow, event_type: "agent_request.created" | "agent_request.decided", actor_type: "user" | "integration" | "system", actor_id: string, metadata: Record<string, unknown>) {
  recordEvent(db, {
    correlation_id: `agent-request-${row.request_id}`,
    rfp_id: row.rfp_id,
    event_type,
    actor_type,
    actor_id,
    new_state: row.status,
    related_object_type: "agent_request",
    related_object_id: row.request_id,
    metadata,
  });
}

export interface FileRequestInput {
  agent_name: string;
  on_behalf_of: string;
  kind: AgentRequestKind;
  rfp_id?: string | null;
  object_ids?: string[];
  summary: string;
  rationale?: string | null;
  /** The confirm act a person is asked to do on its page, and its input, already checked by the act door (./acts.ts). */
  act?: string;
  act_input?: Record<string, unknown>;
}

export type FileRequestResult = { ok: true; request: AgentRequestRow; open_in_app: string } | { ok: false; error: string };

export const MAX_OPEN_REQUESTS_PER_AGENT = 20;
const MAX_ANSWERS_PER_REQUEST = 100;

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
  if (input.kind === "act" && input.act) {
    // A writer's confirm act with a page, which the person does there; no card.
    const def = defOf(input.act);
    if (object_ids.length || !def || def.class !== "confirm" || def.who !== "writer" || !ACT_PAGE[def.name]) return { ok: false, error: "An act request names a confirm act a person does on its page." };
  } else if (input.kind === "act") {
    // Filed only by the act door (./acts.ts), for the card it just made: one pending card, made by this agent.
    const card = object_ids.length === 1 ? db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, object_ids[0])).get() : undefined;
    if (!card?.action || card.decision !== "pending" || card.created_by !== `agent.${input.agent_name}`) return { ok: false, error: "An act request names the one card this agent just made." };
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
      ...(input.kind === "act" && input.act ? { act: input.act, act_input: input.act_input ?? {} } : {}),
    })
    .returning()
    .get();
  event(db, row, "agent_request.created", "integration", `agent.${input.agent_name}`, { kind: row.kind, objects: object_ids.length, on_behalf_of: row.on_behalf_of });
  return { ok: true, request: row, open_in_app: requestHref(row) };
}

/** The act request filed for a card: who it was filed for is read from here, never from the key (D-189). */
export function actRequestFor(db: Db, card_id: string): AgentRequestRow | undefined {
  return db
    .select()
    .from(agent_requests)
    .where(eq(agent_requests.kind, "act"))
    .orderBy(desc(agent_requests.created_at))
    .all()
    .find((r) => r.object_ids[0] === card_id);
}

/** An act request's card: the stored proposal it names. */
const cardOf = (db: Db, row: Pick<AgentRequestRow, "object_ids">) =>
  row.object_ids[0] ? db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, row.object_ids[0])).get() : undefined;

/** Leaves an act request's card unpressed: closing the request any way but its press runs nothing (D-189). */
function leaveCard(db: Db, row: AgentRequestRow, actor_type: "user" | "system", actor_id: string) {
  const card = cardOf(db, row);
  if (!card || card.decision !== "pending") return;
  const left = db
    .update(proposed_changes)
    .set({ decision: "rejected", decided_by: actor_id, decided_at: new Date().toISOString() })
    .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
    .run().changes;
  if (!left) return;
  recordEvent(db, {
    correlation_id: `agent-request-${row.request_id}`,
    rfp_id: card.rfp_id,
    event_type: "proposed_change.rejected",
    actor_type,
    actor_id,
    previous_state: "pending",
    new_state: "rejected",
    related_object_type: "proposed_change",
    related_object_id: card.proposed_change_id,
    metadata: { source: card.source, batch_id: card.batch_id, action: card.action },
  });
}

/**
 * D-189. An act request whose person can't act any more (their account turned off or gone, or
 * made a viewer) is declined, and its card left, the next time requests are read: nobody else may
 * press a card filed for them, or close a confirm act asked of them, so it would wait for
 * ever and hold one of the agent's open slots.
 * The system's housekeeping, written only when such a request is open. Returns how many.
 */
function settleActRequests(db: Db, now = new Date()): number {
  const open = db.select().from(agent_requests).where(and(eq(agent_requests.kind, "act"), eq(agent_requests.status, "open"))).all();
  if (!open.length) return 0;
  const people = [...new Set(open.map((r) => r.on_behalf_of))];
  const able = new Map(
    db
      .select({ actor_id: accounts.actor_id, off: accounts.turned_off_at, role: accounts.role })
      .from(accounts)
      .where(inArray(accounts.actor_id, people))
      .all()
      .map((a) => [a.actor_id, !a.off && a.role !== "viewer"] as const),
  );
  // With sign-in off nobody has an account, and everyone acts as a writer (`agentRole`).
  const gone = new Set(people.filter((p) => (able.has(p) ? !able.get(p) : signInOn())));
  let settled = 0;
  for (const row of open.filter((r) => gone.has(r.on_behalf_of))) {
    const closed = db
      .update(agent_requests)
      .set({ status: "declined", decided_by: "system", decided_at: now.toISOString(), decision_note: "The person it was filed for can't act any more, so nobody else can do it." })
      .where(and(eq(agent_requests.request_id, row.request_id), eq(agent_requests.status, "open")))
      .returning()
      .get();
    if (!closed) continue;
    leaveCard(db, closed, "system", "system");
    event(db, closed, "agent_request.decided", "system", "system", { decision: "decline", approved: 0, skipped: 0, reason: "person_cannot_act" });
    settled++;
  }
  return settled;
}

/** Closes an act request as its card's press left it: done when the act ran, declined when the person left the card (./acts.ts). */
export function closeActRequest(db: Db, row: AgentRequestRow, actor_id: string, status: "done" | "declined", note: string, now = new Date()): AgentRequestRow | null {
  const closed = db
    .update(agent_requests)
    .set({ status, decided_by: actor_id, decided_at: now.toISOString(), decision_note: note })
    .where(and(eq(agent_requests.request_id, row.request_id), eq(agent_requests.status, "open")))
    .returning()
    .get();
  if (closed) event(db, closed, "agent_request.decided", "user", actor_id, { decision: status === "done" ? "press" : "decline", approved: 0, skipped: 0 });
  return closed ?? null;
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
  if (input.decision === "approve" && row.kind === "act") return { ok: false, error: row.act ? "Do this on its page, then mark it done." : "Press it on its card in Today, or decline it." };
  if (input.decision === "approve" && row.kind !== "approve_answers") return { ok: false, error: "Do this one on its page, then mark it done." };

  let approved = 0;
  const skipped: Array<{ id: string; error: string }> = [];
  if (input.decision === "approve") {
    const wanted = new Set(input.approve_ids ?? row.object_ids);
    const ids = row.object_ids.filter((i) => wanted.has(i));
    // The same rule as the Approve button. A version the checks haven't read waits.
    const checked = checkedVersions(db, ids);
    for (const id of ids) {
      if (!checked.has(id)) {
        skipped.push({ id, error: "The checks haven't read this version yet." });
        continue;
      }
      // The same refusals as Review's Approve: nothing more is approved on a closed RFP, and a contradicted
      // statement needs the person's written reason, which only Review asks for.
      const item = db.select({ rfp_id: response_items.rfp_id, flags: response_items.governance_flags }).from(response_items).where(eq(response_items.response_item_id, id)).get();
      const closed = item ? closedRefusal(db, item.rfp_id, "approved") : null;
      if (closed) {
        skipped.push({ id, error: closed });
        continue;
      }
      if (item?.flags.some((f) => f.verdict === "red")) {
        skipped.push({ id, error: "A check found a statement in it that may not be correct, so approve it on Review with your reason." });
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
  // Marked done or declined, an act's card is left as it is: nothing runs but its press (D-189).
  if (row.kind === "act") leaveCard(db, closed, "user", actor_id);
  event(db, closed, "agent_request.decided", "user", actor_id, { decision: input.decision, approved, skipped: skipped.length });
  return { ok: true, approved, skipped };
}

const defOf = (name: string | null | undefined) => (name && Object.hasOwn(REGISTRY, name) ? (REGISTRY[name as keyof typeof REGISTRY] as unknown as ActionDef) : undefined);

/**
 * A confirm request's act, checked again as things are now, as the person it was filed
 * for would take it at its page's button: the act's sentence now, or why it no longer applies. It
 * only reads: it writes no row and no event, charges nothing, and never closes the request.
 */
function confirmNow(db: Db, row: AgentRequestRow, def: ActionDef): { says: string | null; stale: string | null } {
  const person_id = db.select({ id: accounts.person_id }).from(accounts).where(eq(accounts.actor_id, row.on_behalf_of)).get()?.id ?? row.on_behalf_of;
  const principal = { person_id, actor_id: row.on_behalf_of, role: "writer" as const, via: "button" as const, correlation_id: `agent-request-${row.request_id}` };
  const checked = checkAction(def, principal, row.act_input ?? {}, db);
  if (!checked.ok) return { says: null, stale: `No longer applies: ${checked.message}` };
  const drawn = def.preview?.(checked.input, { db, principal });
  // A preview that waits on a read is drawn on the page instead.
  if (!drawn || drawn instanceof Promise) {
    if (drawn instanceof Promise) drawn.catch(() => undefined);
    return { says: null, stale: null };
  }
  return isActionRefusal(drawn) ? { says: null, stale: `No longer applies: ${drawn.message}` } : { says: drawn.says, stale: null };
}

/** What Today and Settings › Agents show of an act request: the card's own sentence and act, from the stored proposal (D-189), or a confirm act checked again now. */
function actView(db: Db, row: AgentRequestRow) {
  const asked = defOf(row.act);
  if (row.act && asked) {
    const now = confirmNow(db, row, asked);
    return {
      title: now.says ?? row.summary,
      act_title: asked.title,
      undo: asked.undo,
      lasting: typeof asked.lasting === "string" ? asked.lasting : null,
      pressable: false,
      stale: now.stale,
      page: actPageName(asked.name),
      href: actPagePath(asked.name, { ...(row.act_input ?? {}), rfp_id: row.rfp_id }) ?? requestHref(row),
    };
  }
  const card = cardOf(db, row);
  const def = defOf(card?.action);
  if (!card || !def) return null;
  const says = (card.preview as { says?: unknown } | null)?.says;
  return {
    title: typeof says === "string" && says.trim() ? says : row.summary,
    act_title: def.title,
    undo: def.undo,
    lasting: def.undo === "none" && typeof def.lasting === "string" ? def.lasting : null,
    // With AGENT_ACTS off the card reads as a plain request: its page, Mark done and Decline.
    pressable: agentActsOn() && card.decision === "pending",
    stale: null,
    page: null,
    href: landsOnPath(def, card.action_input, card.rfp_id) ?? requestHref(row),
  };
}

/**
 * Open requests as the Today and Settings cards show them. Reading them first declines the act
 * requests nobody can press any more (`settleActRequests`), so no reader is shown one.
 */
export function openRequestViews(db: Db) {
  settleActRequests(db);
  const rows = openRequests(db);
  const ids = [...new Set(rows.map((r) => r.rfp_id).filter((x): x is string => !!x))];
  const names = new Map(
    ids.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all().map((r) => [r.id, r.name] as const) : [],
  );
  return rows.map((r) => {
    const act = r.kind === "act" ? actView(db, r) : null;
    return {
      request_id: r.request_id,
      agent_name: r.agent_name,
      on_behalf_of: r.on_behalf_of,
      rfp_id: r.rfp_id,
      kind: r.kind,
      kind_label: act?.act_title ?? REQUEST_KIND_LABEL[r.kind],
      summary: r.summary,
      rationale: r.rationale,
      objects: r.object_ids.length,
      rfp_name: r.rfp_id ? (names.get(r.rfp_id) ?? null) : null,
      href: act?.href ?? requestHref(r),
      created_at: r.created_at,
      ...(act ? { act: { title: act.title, undo: act.undo, lasting: act.lasting, pressable: act.pressable, stale: act.stale, page: act.page } } : {}),
    };
  });
}
