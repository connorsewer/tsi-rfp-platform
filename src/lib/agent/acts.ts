import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { shownHref } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { ACT_PAGE, actPagePath } from "@/lib/actions/act-page";
import { once } from "@/lib/actions/calls";
import { cardable, mintCard, press, pressGate } from "@/lib/actions/cards";
import { checkAction, runAction, type ActionDef } from "@/lib/actions/define";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { definitions } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { AGENT_REQUEST_KIND } from "@/lib/domain/enums";
import { accounts, action_calls, agent_requests, proposed_changes } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { practiceIds } from "@/lib/tour/practice-scope";
import { untrusted, type AgentIdentity, type Op, type OpContext, type OpKind } from "./ops";
import { closeActRequest, fileRequest, MAX_OPEN_REQUESTS_PER_AGENT } from "./requests";
import { ensureAgentBudget } from "./spend";
import { ensureAgentChangeRate } from "./change-rate";
import { MAX_AGENT_CHANGES_PER_HOUR } from "./key-limits";
import { FILE_ACTS } from "@/lib/ask/file-part";
import { NOTE_ACTS } from "@/lib/ask-notes/notes";
import { agentActsOn } from "./switch";

/**
 * D-189. An outside agent's acts are the action definitions, the same ones a
 * page's button and Ask run, served while AGENT_ACTS is on (`./switch.ts`). A key's lanes decide
 * each act's door:
 * - a do act that can be taken back runs, on a key with the work lane;
 * - an act that proposes words runs too (its words wait on Draft › Changes), on the propose lane;
 * - anything else a person may press goes on a card in the key's person's Today, on the propose
 *   lane: a do act that can't be taken back, every show act, and on a key without work any do act.
 *   A key never runs what can't be taken back (D-181's rule for Ask, for keys too);
 * - confirm and line acts have no door. A person does them on their page; an agent asks with
 *   ask_person.
 *
 * The agent acts as itself (`agent.<name>`, `via: "mcp"`) for its key's person, whose role is read
 * again on every call and capped at writer: a super admin's act never reaches a key, and a
 * key whose person can't change anything reads only. Its runs are charged to it, inside its daily
 * cap (D-182); a press on its card is the person's own, charged to their week.
 *
 * An agent's run has no Ask turn, so Undo this turn never covers it: each call is its own unit, and
 * undo_call takes it back (D-568, `./undo-call.ts`). Every event it writes is an integration's and names the person (`on_behalf_of`).
 */

/**
 * Acts on what is the person's own and nobody else's, which an agent, acting as itself, has none of: Ask's
 * tables on their Insights (D-217), the files they attached in Ask (D-218), and the notes Ask reads (D-215): those come only
 * from a person's own words.
 */
const PERSON_OWN = new Set(["insights_keep_table", "insights_remove_table", ...FILE_ACTS, ...NOTE_ACTS]);

/** How a key takes an act: it runs, or it waits on a card for the key's person to press. */
export type AgentDoor = "runs" | "card";

/**
 * The door an act has for a key with these lanes, acting with this role (null: the key's person
 * can't change anything). Fixed by the definition's class and undo, never by what a call says.
 */
export function agentDoor(def: Pick<ActionDef, "name" | "class" | "undo" | "who" | "describe" | "preview" | "proposes">, lanes: ReadonlySet<OpKind>, role: "writer" | null): AgentDoor | null {
  if (role !== "writer" || def.who === "super_admin" || !def.describe || PERSON_OWN.has(def.name)) return null;
  if (def.class === "do" && def.undo === "reversed") return lanes.has("work") ? "runs" : lanes.has("propose") && def.preview ? "card" : null;
  // What it proposes waits for a writer on Draft › Changes, so it is called directly; its drafter spends inside the key's cap.
  if (def.proposes) return lanes.has("propose") ? "runs" : null;
  if (cardable(def) && def.preview) return lanes.has("propose") ? "card" : null;
  return null;
}

/** The lane an act's tool sits in for its door: a run of a do act is work; a card, or words proposed, is propose. */
const laneOf = (def: Pick<ActionDef, "proposes">, door: AgentDoor): OpKind => (door === "runs" && !def.proposes ? "work" : "propose");

/**
 * The role an agent acts with: its person's, read again on each call, at most a writer.
 * Null when its person can't change anything (turned off, a viewer, or no account with sign-in on):
 * then the key reads only.
 */
export function agentRole(db: Db, agent: Pick<AgentIdentity, "on_behalf_of">): "writer" | null {
  const a = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get();
  if (!a) return signInOn() ? null : "writer";
  return a.off || a.role === "viewer" ? null : "writer";
}

/**
 * Who an agent's act runs for: the agent itself, for its key's person, as a writer at most. Null when the person can't change anything.
 * The call's id is its unit (D-568): every event the act writes carries it as `turn_id`, as an Ask turn's do, so undo_call finds them.
 */
export function agentPrincipal(db: Db, agent: AgentIdentity, correlation_id: string): Principal | null {
  const role = agentRole(db, agent);
  if (!role) return null;
  const person_id = db.select({ id: accounts.person_id }).from(accounts).where(eq(accounts.actor_id, agent.on_behalf_of)).get()?.id ?? agent.on_behalf_of;
  return { person_id, actor_id: agent.actor_id, role, via: "mcp", correlation_id, turn_id: correlation_id, on_behalf_of: agent.on_behalf_of };
}

/**
 * The surface's own ops it keeps while it serves the definitions, each with why, until its area
 * defines it: a ceiling, so the list only shrinks. Every read op is kept too (a definition is an act).
 */
export const KEPT_OPS: Readonly<Record<string, string>> = {
  ask_library: "A library search that spends: Ask reads the library through a page view, and an agent keeps this read.",
  ask_person: "The request lane itself (D-079).",
  undo_call: "Undo for one of the agent's own calls (D-568): a call is not an act on a record, and Ask's Undo this turn is a person's panel, not a definition.",
  feedback_reply: "Answers a person's feedback note as Signet (D-239): a note to the sender about the app, not an act on a record.",
};

/**
 * The ops a definition serves in place of while the switch is on, and what an agent calls instead. With the switch
 * off the op is served and does these acts, so `acts.test.ts` holds each to an act an agent may take (D-440).
 */
export const RETIRED_OPS: Readonly<Record<string, readonly string[]>> = {
  draft_answer: ["answer_draft"],
  revise_answer: ["answer_revise"],
  draft_all: ["draft_all"],
  stop_drafting: ["draft_all_stop"],
  run_checks: ["answer_run_checks"],
  draft_sme_question: ["sme_question_draft"],
  set_question_owner: ["owner_assign", "owner_assign_scope"],
  // confirm_field, record_sme_reply, edit_answer and write_answer did a person's own act, so they are gone in both modes (PERSON_ONLY_OPS).
};

/** What a call to a person-only op is told: the words, the ops it names, and the act it may ask a person for by name. */
export type PersonOnlyAdvice = { says: string; use: readonly string[]; asks?: string };

/**
 * D-440. The ops D-079 served that did a person's own act: confirming a field and recording an expert's reply are
 * always-human (confirm acts), and an answer's own words are a person's (line acts). An agent never does them,
 * with AGENT_ACTS on or off. A call to one gets the words for the mode it is served in: what to do instead.
 */
export const PERSON_ONLY_OPS: Readonly<Record<string, { off: PersonOnlyAdvice; on: PersonOnlyAdvice }>> = {
  confirm_field: {
    off: { says: "Only a person confirms a field. Ask your person with ask_person, and they confirm it on the RFP's page.", use: ["ask_person"] },
    on: {
      says: 'Only a person confirms a field. Ask your person for it with ask_person, kind "act", act "extracted_field_confirm". They confirm it on the RFP\'s page.',
      use: ["ask_person"],
      asks: "extracted_field_confirm",
    },
  },
  record_sme_reply: {
    off: { says: "Only a person records what an expert said. Ask your person with ask_person, and they record it on the RFP's page.", use: ["ask_person"] },
    on: {
      says: 'Only a person records what an expert said. Ask your person for it with ask_person, kind "act", act "sme_answer_record". They record it on the RFP\'s page.',
      use: ["ask_person"],
      asks: "sme_answer_record",
    },
  },
  edit_answer: {
    off: {
      says: "Only a person writes an answer's words. Use revise_answer with your note: it drafts the next version, which waits for a person to approve it.",
      use: ["revise_answer"],
    },
    on: { says: "Only a person writes an answer's words. Use answer_revise: your words wait as a proposed change that a writer accepts or rejects.", use: ["answer_revise"] },
  },
  write_answer: {
    off: { says: "Only a person writes an answer's words. Use draft_answer to draft it from the library, or ask your person with ask_person.", use: ["draft_answer", "ask_person"] },
    on: { says: "Only a person writes an answer's words. Use answer_draft to draft it from the library, or ask your person with ask_person.", use: ["answer_draft", "ask_person"] },
  },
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

const RUNS = `It runs as soon as you call it, recorded as you, for the person you work for. It returns a call_id: undo_call with it takes the change back, unless someone has changed the record since. At most ${MAX_AGENT_CHANGES_PER_HOUR} calls that change records an hour. Call it with dry_run first when unsure.`;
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
  // D-132: an act on a practice RFP reads as if the RFP weren't there, by the act's own RFP as well as the ids runOp checked.
  const parsed = def.input.safeParse(raw);
  const rfp_id = parsed.success ? def.rfp?.(parsed.data) : undefined;
  if (rfp_id && practiceIds(db).has(rfp_id)) return { error: `No RFP ${rfp_id}.` };

  if (dry === true) return wouldDo(db, def, door, principal, raw);
  const idem = typeof key === "string" ? `mcp.${agent.name}:${key}` : undefined;
  if (door === "runs") {
    // runOp checks the cap before a work-lane run; words proposed spend the drafter's call inside the same cap.
    if (def.proposes) ensureAgentBudget(db, agent.name, agent.daily_cap_usd);
    // D-568 step B: at most so many changing calls an hour. Only here: undo_call and every read stay open.
    ensureAgentChangeRate(db, agent.name);
    const ran = await runAction(def, principal, raw, { db, gateway: ctx.gateway, ...(idem ? { idempotency_key: idem } : {}) });
    return withCallId(db, ran, idem, ctx.correlation_id);
  }
  const card = () => putOnCard(ctx, def, principal, raw, rfp_id ?? null, typeof reason === "string" && reason.trim() ? reason.trim() : null);
  return idem ? once(db, { key: idem, action: def.name, principal }, card) : card();
}

/**
 * D-568: a run that went through says its call id, which undo_call takes. A retry with the same
 * idempotency key ran nothing, so it names the first call, the one that wrote.
 */
function withCallId(db: Db, ran: unknown, idem: string | undefined, correlation_id: string): unknown {
  if (!ran || typeof ran !== "object" || Array.isArray(ran) || isActionRefusal(ran) || (ran as { ok?: unknown }).ok === false) return ran;
  const first = idem ? db.select({ id: action_calls.correlation_id }).from(action_calls).where(eq(action_calls.idempotency_key, idem)).get()?.id : undefined;
  return { ...ran, call_id: first ?? correlation_id };
}

/** dry_run: the act checked and its preview drawn, as the card or the run would, and nothing written. */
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
 * the person's name as the key holds it now. The card counts toward the agent's open requests,
 * checked before it is made. Its sentence and before-and-after are the app's preview; the
 * agent's own words are only its reason, shown as its own.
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
 * button, as them and charged to their week, with every check a press makes. The request
 * closes done with the act's own sentence; a press that refuses leaves both waiting. Only while
 * AGENT_ACTS is on: off, the card reads as a plain request. Declining runs nothing (`decideRequest`).
 */
export async function pressActRequest(db: Db, principal: Principal, request_id: string, gateway?: AiGateway): Promise<{ ok: true; message: string; refresh: string[] } | ActionRefusal> {
  const row = db.select().from(agent_requests).where(eq(agent_requests.request_id, request_id)).get();
  if (!row || row.kind !== "act") return refuse("invalid_input", "That request is gone.");
  if (!row.object_ids[0]) return refuse("invalid_input", "This one is done on its page: open it, then mark it done.");
  if (row.status !== "open") return refuse("stale_card", "That request is already closed.");
  if (!agentActsOn()) return refuse("not_allowed", "Agents' cards are off. Do it on its page, then mark it done.");
  const pressed = await press(db, principal, { card_id: row.object_ids[0], decision: "accepted" }, undefined, gateway);
  if (!pressed.ok) return pressed;
  closeActRequest(db, row, principal.actor_id, "done", pressed.message);
  return { ok: true, message: pressed.message, refresh: pressed.refresh };
}

/**
 * D-189: the confirm acts an agent may ask its person to do. A writer's, with a page to do
 * it on (`ACT_PAGE`): a confirm act is a person's word, so the request only opens that page. A super
 * admin's act is never asked for by name, and a line act never (it is a person's own).
 */
export function askable(def: Pick<ActionDef, "name" | "class" | "who" | "describe" | "messageOnly">): boolean {
  // D-421: an act whose words are the person's own message is never filed for them by an agent.
  return def.class === "confirm" && def.who !== "super_admin" && !!def.describe && !!ACT_PAGE[def.name] && !def.messageOnly;
}

const ASK_ACT = (names: string[]) =>
  ` To ask them for one of the app's acts only a person confirms, pass kind "act" with act (its name) and input (what it takes, as its page would): it is checked now, and the request names it in the app's words and opens its page, where the person does it. Acts you may ask for this way: ${names.join(", ")}. For anything else only a person does, pass one of the other kinds as before.`;

/** ask_person as served while AGENT_ACTS is on: the same op, and a request for a confirm act by name. */
export function askPersonOp(base: Op): Op {
  const names = definitions().filter(askable).map((d) => d.name);
  return {
    ...base,
    description: base.description + ASK_ACT(names),
    input: {
      ...base.input,
      kind: z.enum(AGENT_REQUEST_KIND),
      act: z.string().min(1).optional().describe('With kind "act": the act\'s name, one of those listed.'),
      input: z.record(z.string(), z.unknown()).optional().describe('With kind "act": the act\'s input, every field it takes.'),
    },
    run: (ctx, args) => {
      const a = args as { kind: string; act?: string; input?: Record<string, unknown>; summary: string; rationale?: string; rfp_id?: string };
      if (a.kind !== "act" && a.act === undefined && a.input === undefined) return base.run(ctx, args);
      return askForAct(ctx, a);
    },
  };
}

/**
 * Files a request for a confirm act: checked as the agent's own act would be (its person's role,
 * a closed or practice RFP, the input), its sentence drawn by the act's preview, and the request
 * opening its page. The agent's words go only in the rationale.
 */
async function askForAct(ctx: OpContext, a: { kind: string; act?: string; input?: Record<string, unknown>; summary: string; rationale?: string; rfp_id?: string }) {
  const { db, agent } = ctx;
  if (a.kind !== "act" || !a.act) return { error: 'Pass kind "act" with act and input together.' };
  const def = definitions().find((d) => d.name === a.act);
  if (!def) return { error: `No act named ${a.act}.` };
  if (def.who === "super_admin") return { error: `${def.title} is a super admin's, and no agent asks for it by name. Say what you found with kind other.` };
  if (def.class === "line") return { error: `${def.title} is a person's own, and no agent asks for it by name. Say what you found with kind other.` };
  if (def.class !== "confirm") return { error: `${def.name} is a tool of its own: call it, and it runs or goes on a card.` };
  if (!askable(def)) return { error: `${def.title} has no page to open, so ask in words with kind other.` };
  const principal = agentPrincipal(db, agent, ctx.correlation_id);
  if (!principal) return { error: `${agent.on_behalf_of} can't make changes, so agent ${agent.name} only reads.` };
  const checked = checkAction(def, principal, a.input ?? {}, db);
  if (!checked.ok) return checked;
  const rfp_id = def.rfp?.(checked.input) ?? a.rfp_id ?? null;
  if (rfp_id && practiceIds(db).has(rfp_id)) return { error: `No RFP ${rfp_id}.` };
  const drawn = def.preview ? await def.preview(checked.input, { db, principal }) : null;
  if (drawn && isActionRefusal(drawn)) return drawn;
  // Only the sentence: never the before and after, or anything an act's page links to.
  const says = drawn?.says ?? def.title;
  const act_input = checked.input as Record<string, unknown>;
  const waiting = alreadyAsked(db, agent.on_behalf_of, def.name, act_input);
  if (waiting) return { error: `Already waiting on ${agent.on_behalf_of}'s Today: "${waiting.summary}" (request ${waiting.request_id}). my_requests says how it ends.` };
  const words = [a.summary.trim(), a.rationale?.trim()].filter(Boolean).join("\n\n");
  const filed = fileRequest(db, { agent_name: agent.name, on_behalf_of: agent.on_behalf_of, kind: "act", rfp_id, summary: says, rationale: words || null, act: def.name, act_input });
  if (!filed.ok) return { error: filed.error };
  // The sentence, the request and its page: nothing the act shows, links to or would make. The page opens as it always does, with nothing filled in from the input.
  return { says: drawn?.from ? untrusted(says) : says, request_id: filed.request.request_id, open_in_app: shownHref(actPagePath(def.name, { ...act_input, rfp_id }), teamFeaturesOn()) ?? filed.open_in_app };
}

/** An open request for the same act with the same input, for the same person, by any agent. */
function alreadyAsked(db: Db, on_behalf_of: string, act: string, act_input: Record<string, unknown>) {
  const same = JSON.stringify(act_input);
  return db
    .select()
    .from(agent_requests)
    .where(and(eq(agent_requests.kind, "act"), eq(agent_requests.status, "open"), eq(agent_requests.on_behalf_of, on_behalf_of), eq(agent_requests.act, act)))
    .all()
    .find((r) => JSON.stringify(r.act_input) === same);
}
