import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { once } from "@/lib/actions/calls";
import { cardable, mintCard, press, pressGate } from "@/lib/actions/cards";
import { checkAction, runAction, type ActionDef } from "@/lib/actions/define";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { definitions } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { accounts, agent_requests, proposed_changes } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { practiceIds } from "@/lib/tour/practice-scope";
import { untrusted, type AgentIdentity, type Op, type OpContext, type OpKind } from "./ops";
import { closeActRequest, fileRequest, MAX_OPEN_REQUESTS_PER_AGENT } from "./requests";
import { ensureAgentBudget } from "./spend";
import { agentActsOn } from "./switch";

/**
 * D-189 (WO-ask step 2, S2f). An outside agent's acts are the action definitions, the same ones a
 * page's button and Ask run, served while AGENT_ACTS is on (`./switch.ts`). A key's lanes decide
 * each act's door:
 * - a do act that can be taken back runs, on a key with the work lane;
 * - an act that proposes words runs too (its words wait on Draft › Changes), on the propose lane;
 * - anything else a person may press goes on a card in the key's person's Today, on the propose
 *   lane: a do act that can't be taken back, every show act, and on a key without work any do act.
 *   A key never runs what can't be taken back (D-181's rule for Ask, 9 Oct, for keys too);
 * - confirm and line acts have no door. A person does them on their page; an agent asks with
 *   ask_person.
 *
 * The agent acts as itself (`agent.<name>`, `via: "mcp"`) for its key's person, whose role is read
 * again on every call and capped at writer: a super admin's act never reaches a key (G-04), and a
 * key whose person can't change anything reads only. Its runs are charged to it, inside its daily
 * cap (D-182); a press on its card is the person's own, charged to their week.
 *
 * An agent's run has no Ask turn, so Undo this turn never covers it, and no tool here promises an
 * undo. Every event it writes is an integration's and names the person (`on_behalf_of`).
 */

/** How a key takes an act: it runs, or it waits on a card for the key's person to press. */
export type AgentDoor = "runs" | "card";

/**
 * The door an act has for a key with these lanes, acting with this role (null: the key's person
 * can't change anything). Fixed by the definition's class and undo, never by what a call says.
 */
export function agentDoor(def: Pick<ActionDef, "class" | "undo" | "who" | "describe" | "preview" | "proposes">, lanes: ReadonlySet<OpKind>, role: "writer" | null): AgentDoor | null {
  if (role !== "writer" || def.who === "super_admin" || !def.describe) return null;
  if (def.class === "do" && def.undo === "reversed") return lanes.has("work") ? "runs" : lanes.has("propose") && def.preview ? "card" : null;
  // What it proposes waits for a writer on Draft › Changes, so it is called directly; its drafter spends inside the key's cap.
  if (def.proposes) return lanes.has("propose") ? "runs" : null;
  if (cardable(def) && def.preview) return lanes.has("propose") ? "card" : null;
  return null;
}

/** The lane an act's tool sits in for its door: a run of a do act is work; a card, or words proposed, is propose. */
const laneOf = (def: Pick<ActionDef, "proposes">, door: AgentDoor): OpKind => (door === "runs" && !def.proposes ? "work" : "propose");

/**
 * The role an agent acts with: its person's, read again on each call, at most a writer (G-04).
 * Null when its person can't change anything (turned off, a viewer, or no account with sign-in on):
 * then the key reads only (H3).
 */
export function agentRole(db: Db, agent: Pick<AgentIdentity, "on_behalf_of">): "writer" | null {
  const a = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get();
  if (!a) return signInOn() ? null : "writer";
  return a.off || a.role === "viewer" ? null : "writer";
}

/** Who an agent's act runs for: the agent itself, for its key's person, as a writer at most. Null when the person can't change anything. */
export function agentPrincipal(db: Db, agent: AgentIdentity, correlation_id: string): Principal | null {
  const role = agentRole(db, agent);
  if (!role) return null;
  const person_id = db.select({ id: accounts.person_id }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get()?.id ?? agent.on_behalf_of;
  return { person_id, actor_id: agent.actor_id, role, via: "mcp", correlation_id, on_behalf_of: agent.on_behalf_of };
}

/**
 * The surface's own ops it keeps while it serves the definitions, each with why, until its area
 * defines it: a ceiling, so the list only shrinks. Every read op is kept too (a definition is an act).
 */
export const KEPT_OPS: Readonly<Record<string, string>> = {
  ask_library: "A library search that spends: Ask reads the library through a page view, and an agent keeps this read.",
  edit_answer: "Draft's own edit (review/actions.ts saveEdit) is still on the parity baseline.",
  write_answer: "Writing an answer by hand (writeAnswer) is still on the parity baseline.",
  record_sme_reply: "Recording an expert's reply (recordQuestionAnswer) is still on the parity baseline.",
  confirm_field: "Confirming a field (confirmExtractedField) is still on the parity baseline.",
  ask_person: "The request lane itself (D-079).",
};

/** The ops a definition serves in place of while the switch is on, and what an agent calls instead. */
export const RETIRED_OPS: Readonly<Record<string, readonly string[]>> = {
  draft_answer: ["answer_draft"],
  revise_answer: ["answer_revise"],
  draft_all: ["draft_all"],
  stop_drafting: ["draft_all_stop"],
  run_checks: ["answer_run_checks"],
  draft_sme_question: ["sme_question_draft"],
  set_question_owner: ["owner_assign", "owner_assign_scope"],
};

/** What every act tool takes beside the act's own input. */
const dry_run = z.boolean().optional().describe("Check it and say what it would do, changing nothing.");
const idempotency_key = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("Any string unique to this call. If you may retry it (a timeout), send the same key on the retry: it happens once, and the retry gets the first answer.");
const why = z.string().max(2000).optional().describe("One or two lines on why the person should press it. They read it as your words.");

/** The names an act tool adds to the act's own input; no definition may use them. */
export const ACT_TOOL_FIELDS = ["dry_run", "idempotency_key", "why"] as const;

const RUNS = "It runs as soon as you call it, recorded as you, for the person you work for. There is no undo for you here: call it with dry_run first when unsure.";
const PROPOSES = "It changes nothing: the new words wait as a proposed change on Draft › Changes, where a writer accepts or rejects them. The drafter's call counts toward your daily cap.";
const CARD = (def: Pick<ActionDef, "undo">) =>
  `It doesn't run: it puts a card on the Today of the person you work for, saying what it will do, and it runs only if they press it, as them${def.undo === "none" ? ". The card says it can't be undone" : ""}. Give your reason in why. Say it waits for them, never that it is done.`;

function describeFor(def: ActionDef, door: AgentDoor): string {
  const how = door === "card" ? CARD(def) : def.proposes ? PROPOSES : RUNS;
  return `${def.describe} ${how} ${def.undo === "none" && def.lasting && door === "runs" ? `${def.lasting} ` : ""}dry_run checks it and says what it would do, changing nothing.`;
}

/** One act as an agent's tool, for its door. */
function actOp(def: ActionDef, door: AgentDoor): Op {
  const shape = (def.input as unknown as z.ZodObject).shape;
  return {
    name: def.name,
    title: def.title,
    description: describeFor(def, door),
    kind: laneOf(def, door),
    input: { ...shape, dry_run, idempotency_key, ...(door === "card" ? { why } : {}) },
    run: (ctx, args) => runAct(ctx, def, door, args as Record<string, unknown>),
  };
}

/**
 * The act tools for a key with these lanes, acting as a writer: what its role may still take away
 * is read when it calls (`agentPrincipal`). Nothing here reads the database, so the lane gate
 * refuses before anything is touched (D-157).
 */
export function actOps(lanes: ReadonlySet<OpKind>): Op[] {
  return definitions().flatMap((def) => {
    const door = agentDoor(def, lanes, "writer");
    return door ? [actOp(def, door)] : [];
  });
}

/** An act tool by name, for a key with these lanes; null when the act has no door for it. */
export function actOpFor(name: string, lanes: ReadonlySet<OpKind>): Op | null {
  return actOps(lanes).find((o) => o.name === name) ?? null;
}

/** The sentence an agent reads of a preview: labelled as untrusted when words in it came from outside TSI, and the before and after only when they didn't. */
function sentenceOf(drawn: { says: string; shows?: unknown; from?: unknown }) {
  return drawn.from ? { says: untrusted(drawn.says) } : { says: drawn.says, ...(drawn.shows !== undefined ? { shows: drawn.shows } : {}) };
}

async function runAct(ctx: OpContext, def: ActionDef, door: AgentDoor, args: Record<string, unknown>): Promise<unknown> {
  const { db, agent } = ctx;
  const { dry_run: dry, idempotency_key: key, why: reason, ...raw } = args;
  const principal = agentPrincipal(db, agent, ctx.correlation_id);
  if (!principal) return { error: `${agent.on_behalf_of} can't make changes, so agent ${agent.name} only reads.` };
  // D-132: an act on a practice RFP reads as if the RFP weren't there, by the act's own RFP as well as the ids runOp checked (H10).
  const parsed = def.input.safeParse(raw);
  const rfp_id = parsed.success ? def.rfp?.(parsed.data) : undefined;
  if (rfp_id && practiceIds(db).has(rfp_id)) return { error: `No RFP ${rfp_id}.` };

  if (dry === true) return wouldDo(db, def, door, principal, raw);
  const idem = typeof key === "string" ? `mcp.${agent.name}:${key}` : undefined;
  if (door === "runs") {
    // runOp checks the cap before a work-lane run; words proposed spend the drafter's call inside the same cap (H7).
    if (def.proposes) ensureAgentBudget(db, agent.name, agent.daily_cap_usd);
    return runAction(def, principal, raw, { db, gateway: ctx.gateway, ...(idem ? { idempotency_key: idem } : {}) });
  }
  const card = () => putOnCard(ctx, def, principal, raw, rfp_id ?? null, typeof reason === "string" && reason.trim() ? reason.trim() : null);
  return idem ? once(db, { key: idem, action: def.name, principal }, card) : card();
}

/** dry_run: the act checked and its preview drawn, as the card or the run would, and nothing written (H7). */
async function wouldDo(db: Db, def: ActionDef, door: AgentDoor, principal: Principal, raw: unknown) {
  const checked = checkAction(def, principal, raw, db);
  if (!checked.ok) return checked;
  const drawn = def.preview ? await def.preview(checked.input, { db, principal }) : null;
  if (drawn && isActionRefusal(drawn)) return drawn;
  return {
    would: door === "card" ? "card" : def.proposes ? "propose" : "run",
    ...(drawn ? sentenceOf(drawn) : { says: def.describe }),
    ...(def.undo === "none" && def.lasting ? { lasting: def.lasting } : {}),
  };
}

type Filed = { card: { id: string; says: ReturnType<typeof sentenceOf>["says"] }; request_id: string; open_in_app: string; waits: string };

/**
 * Puts an act on a card for the key's person and files it in their Today as an `act` request, in
 * the person's name as the key holds it now (H1). The card counts toward the agent's open requests,
 * checked before it is made (H7). Its sentence and before-and-after are the app's preview; the
 * agent's own words are only its reason, shown as its own (H4).
 */
async function putOnCard(ctx: OpContext, def: ActionDef, principal: Principal, raw: unknown, rfp_id: string | null, reason: string | null): Promise<Filed | ActionRefusal> {
  const { db, agent } = ctx;
  const open = db
    .select({ id: agent_requests.request_id })
    .from(agent_requests)
    .where(and(eq(agent_requests.agent_name, agent.name), eq(agent_requests.status, "open")))
    .all().length;
  if (open >= MAX_OPEN_REQUESTS_PER_AGENT) return refuse("not_allowed", `This agent already has ${open} open requests. Wait for a person to work through them.`);
  const minted = await mintCard(db, def, principal, raw);
  if (!minted.ok) return minted;
  const filed = fileRequest(db, { agent_name: agent.name, on_behalf_of: agent.on_behalf_of, kind: "act", rfp_id, object_ids: [minted.card_id], summary: minted.says, rationale: reason });
  if (!filed.ok) {
    leaveUnfiled(db, principal, minted.card_id);
    return refuse("not_allowed", filed.error);
  }
  return {
    card: { id: minted.card_id, says: sentenceOf(minted).says },
    request_id: filed.request.request_id,
    open_in_app: filed.open_in_app,
    waits: `It waits on ${agent.on_behalf_of}'s Today and runs only if they press it. Nothing has changed yet; my_requests says how it ended.`,
  };
}

/** A card whose request couldn't be filed (another call filled the agent's last slot first) is left at once, so none waits unseen. */
function leaveUnfiled(db: Db, principal: Principal, card_id: string) {
  const card = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card_id)).get();
  if (!card) return;
  db.update(proposed_changes).set({ decision: "rejected", decided_by: principal.actor_id, decided_at: new Date().toISOString() }).where(eq(proposed_changes.proposed_change_id, card_id)).run();
  appendEvent(db, principal, {
    rfp_id: card.rfp_id,
    event_type: "proposed_change.rejected",
    previous_state: "pending",
    new_state: "rejected",
    related_object_type: "proposed_change",
    related_object_id: card_id,
    metadata: { source: card.source, batch_id: card.batch_id, action: card.action },
  });
}

/** The gate a press on an act request's card needs: its act's `who`, as for any card (`pressGate`). */
export function actRequestGate(db: Db, request_id: string): ActionDef["who"] {
  const card_id = db.select({ ids: agent_requests.object_ids }).from(agent_requests).where(eq(agent_requests.request_id, request_id)).get()?.ids[0];
  return card_id ? pressGate(db, card_id) : "writer";
}

/**
 * The person presses their agent's card from Today (D-189): the same `press` as a card in Ask, at a
 * button, as them and charged to their week, with every check a press makes (H2). The request
 * closes done with the act's own sentence; a press that refuses leaves both waiting. Only while
 * AGENT_ACTS is on: off, the card reads as a plain request (H8). Declining runs nothing (`decideRequest`).
 */
export async function pressActRequest(db: Db, principal: Principal, request_id: string, gateway?: AiGateway): Promise<{ ok: true; message: string; refresh: string[] } | ActionRefusal> {
  const row = db.select().from(agent_requests).where(eq(agent_requests.request_id, request_id)).get();
  if (!row || row.kind !== "act" || !row.object_ids[0]) return refuse("invalid_input", "That request is gone.");
  if (row.status !== "open") return refuse("stale_card", "That request is already closed.");
  if (!agentActsOn()) return refuse("not_allowed", "Agents' cards are off. Do it on its page, then mark it done.");
  const pressed = await press(db, principal, { card_id: row.object_ids[0], decision: "accepted" }, undefined, gateway);
  if (!pressed.ok) return pressed;
  closeActRequest(db, row, principal.actor_id, "done", pressed.message);
  return { ok: true, message: pressed.message, refresh: pressed.refresh };
}
