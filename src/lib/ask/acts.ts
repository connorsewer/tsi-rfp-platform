import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { keptOutcome } from "@/lib/actions/calls";
import { cardable, confirmable, mintCard, type Minted } from "@/lib/actions/cards";
import { contextInput, refreshOf, runAction, type ActionDef, type PersonField, type ProposeResult } from "@/lib/actions/define";
import type { Principal, ToolCall } from "@/lib/actions/principal";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { MESSAGE } from "@/lib/actions/wording";
import { refusal } from "@/lib/actions/refusals";
import { definitions } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, workflow_events } from "@/lib/domain/schema";
import { markedActsOnCards, mayAct } from "./flag";
import { isMarked, type LostOutcome } from "./store";
import { outside, sourcesIn, type Outside } from "./untrusted";
import type { TurnMemo } from "./view";

/**
 * Ask's acts, as tools made from the action definitions (`toolsFor`), so Ask runs
 * exactly what the page's button runs, under the person's own role, and nothing else. Only while
 * Ask may act (`askActsOn`, staging first), and only for a person who can write.
 *
 * D-181's press rule: a do act with no reverse is never run by Ask; it is drawn as a card the person
 * presses. So Ask runs an act itself only when Undo this turn can reverse it (`undo: "reversed"`).
 * Every other do act, and every show act, goes on a card: the act still runs exactly as defined, but
 * a person pressed it. A card needs a preview, so an act without one has no tool yet. A confirm act
 * that names its person fields goes on the always-human card (`confirmable`): its tool takes
 * only the context, and the person fills their own fields and presses. Line acts have no tool: Ask
 * takes the person to the page.
 *
 * An act that proposes words (`proposes`) changes nothing: its run leaves a proposed change the
 * person reads in the conversation, can edit, and accepts or rejects there, as on Draft › Changes.
 * Ask calls it directly, inside the same door as every act.
 *
 * A conversation that has read text from outside TSI (marked) still acts, and every event says so
 * (`marked: true`); with `ASK_ACTS_MARKED=cards` it puts every act on a card instead.
 *
 * Every call carries an idempotency key, the turn and its call id, so a retried step writes once.
 * Its row keeps what the tool returned, and every event the act writes names the call, so a Retry
 * after the step was lost puts the call back rather than running it again (`restoreLost`).
 * The turn's memo is cleared before and after each act, so a page read after it sees what it did.
 */

/**
 * How Ask may take an act: run it, put it on a card for the person to press, put it on the always-human card for the person to
 * fill and press (`confirm`), propose words for the person to decide, or not at all.
 */
export type ActWay = "runs" | "card" | "confirm" | "proposes" | null;

export function actWay(def: Pick<ActionDef, "class" | "undo" | "preview" | "proposes"> & { name?: string; person?: readonly PersonField[] }): ActWay {
  if (def.class === "do" && def.undo === "reversed") return "runs";
  // What it proposes waits for a person in the review, so it is called directly; `defineAction` holds it to a show act with no reverse.
  if (def.proposes) return "proposes";
  // A card shows what pressing does before anyone presses it, so an act needs a preview to go on one.
  if (cardable(def) && def.preview) return "card";
  // D-181 rule 12: AI never approves or submits on its own; the person does it from the always-human card, in their own words.
  if (confirmable(def)) return "confirm";
  return null;
}

// Whether Ask may act for this person at all lives with the flags, so the "/" menu's list (workflows.ts) reads it without the acts.
export { mayAct };

/** Whether an act whose definition is for `who` is offered to someone of this role. */
import { mayRun } from "@/lib/auth/may";
export { mayRun };

/** A refusal a person reads in the panel as it is: the model says only what comes next. */
const SHOWN = "The person sees this sentence under your answer, word for word. Do not repeat it, reword it or say you cannot: say in one sentence what they can do next, from its last sentence, and give them the page where it is done with page_open.";

/** What the model reads when an act refuses: the person's words, the code, and how to go on. */
const FIX: Partial<Record<ActionRefusal["code"], string>> = {
  invalid_input: "Read the page again for the right ids and values, then call it once more.",
  not_allowed: SHOWN,
  rfp_closed: SHOWN,
  moved_on: "Read the page again: something changed since you read it.",
  stale_card: "Read the page again, then make a fresh card.",
  blocked_claim: "Leave out the claim TSI cannot make, and tell the person why.",
};

const RUNS = "It runs as soon as you call it, as the person, and Undo this turn reverses it. Say what you did.";
const PROPOSES =
  "It changes nothing: the new words wait as a proposed change the person reads in this conversation, can edit, and accepts or rejects. Say what you proposed and that it waits for them; never say the answer changed.";
/** D-451: an act a person can change again says how, in place of "cannot be undone", which would be untrue. */
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const CARD = (def: ActionDef) =>
  `It does not run: it puts a card in the conversation saying what it will do, and runs only if the person presses it${def.undo === "none" ? (def.changeable ? `. The card says Undo does not take it back, but ${lower(def.changeable)}` : ". The card says it cannot be undone") : ""}. Say what it will do, never that it is done.`;
const CONFIRM = (def: ActionDef) =>
  `It is always the person's own act, so it does not run: it puts the always-human card in the conversation, where the person ${
    def.person?.some((f) => f.kind !== "leave_out") ? "writes their own words and " : ""
  }presses it, recorded as theirs via Ask. ${def.changeable ? `Undo this turn does not take it back, but ${lower(def.changeable)}` : "It cannot be undone."} Never pick or write what the card leaves to them, and never say it is done.`;

/** What an always-human card's wording asks of Ask, and where it names the words it came from. */
const WORDING = (def: ActionDef) =>
  ` Word ${def.wording!.map((f) => f.label.toLowerCase()).join(" and ")} from what you read; the card shows your wording beside the words it came from, read from the record, and the person may change it before pressing. ${
    def.ownSource ? "The card takes those words from the record itself." : 'Name where they came from as `source`; with nothing to name, make no card and ask the person where the words come from.'
  }`;

const SOURCE = z
  .string()
  .min(1)
  .describe('Where your wording comes from: the id of the record you read the words in this conversation (a line of an RFP\'s file, a question, a library entry, an answer), or "message" for the person\'s own message this turn.');

const sourced = new WeakMap<ActionDef, z.ZodType>();

/** An always-human act's tool input: its context fields, and, when Ask words the record from words it read, their `source`. */
function confirmInput(def: ActionDef): z.ZodType {
  const context = contextInput(def);
  if (!def.wording || def.ownSource || !(context instanceof z.ZodObject)) return context;
  const made = sourced.get(def) ?? context.extend({ source: SOURCE });
  sourced.set(def, made);
  return made;
}

/**
 * What this turn's reads have brought back from outside TSI. The conversation
 * is marked when a step is saved, at its end, so an act called in the same step as a read that
 * returns a buyer's file would not see the mark yet. Each read is tracked from the moment it is
 * called, and an act waits for the reads started before it, then counts what they returned.
 */
export interface OutsideReads {
  /** Tracks one read call; resolves as the read does. */
  track<T>(read: Promise<T>): Promise<T>;
  /** Whether a read this turn has returned text from outside TSI, once every read started so far is back. */
  seen(): Promise<boolean>;
}

export function outsideReads(): OutsideReads {
  let seen = false;
  const pending = new Set<Promise<unknown>>();
  return {
    track(read) {
      const p = read.then((r) => {
        if (sourcesIn(r).length) seen = true;
        return r;
      });
      pending.add(p);
      const done = () => void pending.delete(p);
      p.then(done, done);
      return p;
    },
    async seen() {
      await Promise.allSettled([...pending]);
      return seen;
    },
  };
}

export interface ActContext {
  db: Db;
  principal: Principal;
  turn_id: string;
  conversation_id: string;
  memo: TurnMemo;
  /** The turn's reads, so an act in the same step as one that read outside text is marked too. */
  outside?: Pick<OutsideReads, "seen">;
  /** The definitions to offer; every registered one by default. */
  defs?: readonly ActionDef[];
  /** Where a proposing act's model calls go: the app's gateway, unless an eval run stores or replays them. */
  gateway?: AiGateway;
  /**
   * Every id and page path this conversation's tool calls have returned, through the turn's last saved step: a card's wording
   * names its source from these, so it names only words Ask read as the person.
   */
  read?: ReadonlySet<string>;
}

/** One act tool's result, as the model and the saved turn see it. */
export type ActResult =
  | { ok: false; code: string; error: string; fix: string }
  | { ok: true; card: { id: string; says: string | Outside | null; undo: ActionDef["undo"] }; waits: string }
  | { ok: true; did: string; said: string | null; undo: ActionDef["undo"]; opens: string | null; lands: string | null; recorded: { turn_id: string; via: "ask"; marked?: true } }
  | { ok: true; proposed: { change_id: string; label: string; unsaid?: string[] }; waits: string; recorded: { turn_id: string; via: "ask"; marked?: true } }
  | { ok: true; left: { label: string; why: string } };

/**
 * Whether an act call's kept row (`action_calls.result`) says the act ran: not when the call only made a card, which runs
 * nothing until the person presses it. A row kept without the tool's result ran.
 */
export function ranAct(stored: unknown): boolean {
  const output = (keptOutcome(stored) as { output?: { ok?: unknown; card?: unknown } } | undefined)?.output;
  return !output || (output.ok !== false && output.card === undefined);
}

/** The definitions Ask offers the person as act tools, in the registry's order: each their role may run and Ask may take (`actWay`). */
export function actDefsFor(principal: Principal, defs: readonly ActionDef[] = definitions()): ActionDef[] {
  return mayAct(principal) ? defs.filter((def) => actWay(def) && def.describe && mayRun(def.who, principal.role)) : [];
}

/** The act tools for one turn: one per definition the person's role may run and Ask may take (`actDefsFor`). */
export function toolsFor(ctx: ActContext): ToolSet {
  const out: ToolSet = {};
  for (const def of actDefsFor(ctx.principal, ctx.defs)) {
    const way = actWay(def)!;
    out[def.name] = tool<unknown, ActResult, Record<string, unknown>>({
      description: `${def.describe} ${way === "runs" ? RUNS : way === "proposes" ? PROPOSES : way === "confirm" ? CONFIRM(def) + (def.wording ? WORDING(def) : "") : CARD(def)}`,
      // An always-human act's tool takes no field only the person fills (D-181 rule 12): those wait on the card.
      inputSchema: way === "confirm" ? confirmInput(def) : def.input,
      execute: async (input, { toolCallId }) => {
        ctx.memo.clear();
        try {
          return await act(ctx, def, way, input, { id: `${ctx.turn_id}:${toolCallId}`, act: def.name });
        } finally {
          ctx.memo.clear();
        }
      },
    });
  }
  return out;
}

/**
 * The row an event is about, as the pages mark it: an answer's version, and a comment on it, land
 * on its question's row, since the Draft pages list questions, not versions or threads; anything
 * else on its own id.
 */
function rowOf(e: { related_object_type: string | null; related_object_id: string | null; metadata: unknown }): string | null {
  const requirement_id = (e.metadata as { requirement_id?: unknown } | null)?.requirement_id;
  return (e.related_object_type === "response_item" || e.related_object_type === "answer_comment") && typeof requirement_id === "string" ? requirement_id : e.related_object_id;
}

/**
 * The row an act Ask ran changed, so the page can light it once: what the first event
 * the call wrote is about. Every act Ask runs today writes its task's, milestone's, section's or
 * answer's event first, and pages mark those rows by the same id (`acts.test.ts` lists them). An
 * act whose row no page marks lights nothing.
 */
export function landsOf(db: Db, actor_id: string, call_id: string): string | null {
  const first = db
    .select({ related_object_type: workflow_events.related_object_type, related_object_id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actor_id), sql`json_extract(${workflow_events.metadata}, '$.call.id') = ${call_id}`))
    .orderBy(asc(workflow_events.sequence))
    .get();
  return first ? rowOf(first) : null;
}

/** You are not told of a press, so a promise to confirm one later is a claim you cannot keep. */
const NOT_TOLD = "You are not told when they press it, so never say it is done or sent, and never offer to confirm it later: the card shows what happened.";
const WAITS_CARD = `The person presses the card to run it. Say what it will do once they press it. ${NOT_TOLD}`;
const WAITS_CONFIRM = `The person fills in the card's own fields, if it has any, and presses it themselves. Say what it will do once they press it, and do not pick or write what it leaves to them. ${NOT_TOLD}`;
const WAITS_PROPOSED = "The person reads the proposed words in this conversation and accepts, edits or rejects them. Say what you proposed; do not say the answer changed.";

async function act(ctx: ActContext, def: ActionDef, way: Exclude<ActWay, null>, input: unknown, call: ToolCall): Promise<ActResult> {
  // Read when the act is called: an earlier step may have read a buyer's file and marked the conversation,
  // and a read in this same step marks it only once the step is saved, so its own result counts too.
  const marked = (await ctx.outside?.seen()) || isMarked(ctx.db, ctx.conversation_id);
  // The call rides on the principal, so every event the act writes names it (lib/domain/events.ts).
  const principal: Principal = { ...ctx.principal, ...(marked ? { marked: true as const } : {}), call };
  const idempotency_key = call.id;
  // What the tool returns is kept in the act's own call row, as the model read it, for a Retry after this step is lost.
  const keep = (output: ActResult) => ({ input, output });
  // A proposal already waits for the person, so a marked conversation's cards rule leaves it as it is.
  const carded = way === "card" || way === "confirm" || (way === "runs" && marked && markedActsOnCards());
  const failed = (r: ActionRefusal): ActResult => ({ ok: false, code: r.code, error: r.message, fix: FIX[r.code] ?? "Tell the person what stopped it." });

  if (carded) {
    if (!def.preview) return failed(refusal("outside_no_card"));
    const shown = (minted: Minted): ActResult => {
      // A card's sentence can carry a buyer's words (a form's name), which Ask reads labelled, as on the page.
      const says = minted.from ? outside(minted.from, minted.says) : minted.says;
      return { ok: true, card: { id: minted.card_id, says, undo: def.undo }, waits: way === "confirm" ? WAITS_CONFIRM : WAITS_CARD };
    };
    // Ask's wording names words it read in this conversation as the person, or the person's own message.
    const named = way === "confirm" && def.wording && !def.ownSource;
    const { source, ...rest } = (named ? input : {}) as { source?: unknown };
    if (named && (typeof source !== "string" || (source !== MESSAGE && !ctx.read?.has(source.toLowerCase())))) return failed(refusal("card_no_source"));
    if (def.messageOnly && source !== MESSAGE) return failed(refusal("card_not_their_words"));
    const minted = await mintCard(ctx.db, def, principal, named ? rest : input, { idempotency_key, keep: (m) => keep(shown(m)), ...(named ? { source: source as string } : {}) });
    return isActionRefusal(minted) ? failed(minted) : shown(minted);
  }

  let ran: unknown = input;
  const recorded = { turn_id: ctx.turn_id, via: "ask" as const, ...(marked ? { marked: true as const } : {}) };
  const shown = (result: unknown): ActResult => {
    if (way === "proposes") {
      const r = result as ProposeResult;
      if ("left" in r) return { ok: true, left: r.left };
      return { ok: true, proposed: r.proposed, waits: WAITS_PROPOSED, recorded };
    }
    const said = result as { ok?: boolean; message?: string } | null;
    if (said && said.ok === false) return failed(said.message ? refuse("invalid_input", said.message) : refusal("act_failed", { act: def.title }));
    return {
      ok: true,
      did: def.title,
      said: said?.message ?? null,
      undo: def.undo,
      opens: refreshOf(def, ran as never)[0] ?? null,
      lands: landsOf(ctx.db, principal.actor_id, call.id),
      // Every event the act wrote carries the turn in its metadata, whatever its own correlation id (lib/domain/events.ts).
      recorded,
    };
  };
  const result = await runAction(def, principal, input, {
    db: ctx.db,
    idempotency_key,
    ran: (parsed) => (ran = parsed),
    keep: (r) => keep(shown(r)),
    ...(ctx.gateway ? { gateway: ctx.gateway } : {}),
  });
  return isActionRefusal(result) ? failed(result) : shown(result);
}

/**
 * What an act call did, told from the events it wrote, for a Retry that finds neither its step nor
 * its kept row (`restoreLost`): it ran, as the person, and Undo this turn treats it as any act it
 * ran. A proposal is named from its own row, as the tool named it. Null for an act Ask doesn't run,
 * and for a call that only minted a card.
 */
export function lostOutcome(db: Db, turn_id: string, defs: readonly ActionDef[] = definitions()): LostOutcome {
  return (name, events): ActResult | null => {
    const def = defs.find((d) => d.name === name);
    const way = def ? actWay(def) : null;
    if (!def || (way !== "runs" && way !== "proposes")) return null;
    // A card minted for an act runs nothing until it's pressed: a call whose events are only its card's says nothing ran.
    if (events.every((e) => e.event_type === "proposed_change.proposed" && e.related_object_type === "proposed_change" && typeof e.metadata.action === "string")) return null;
    const recorded = { turn_id, via: "ask" as const, ...(events.some((e) => e.metadata.marked === true) ? { marked: true as const } : {}) };
    if (way === "runs") return { ok: true, did: def.title, said: null, undo: def.undo, opens: null, lands: events[0] ? rowOf(events[0]) : null, recorded };
    const target = events.find((e) => e.event_type === "proposed_change.proposed")?.related_object_id;
    const row = target
      ? db
          .select()
          .from(proposed_changes)
          .where(and(eq(proposed_changes.batch_id, turn_id), eq(proposed_changes.target_id, target), isNull(proposed_changes.action)))
          .orderBy(desc(proposed_changes.created_at))
          .get()
      : undefined;
    if (!row) return null;
    const label = db.select({ label: requirements.source_label }).from(requirements).where(eq(requirements.requirement_id, row.target_id)).get()?.label ?? "The answer";
    return { ok: true, proposed: { change_id: row.proposed_change_id, label }, waits: WAITS_PROPOSED, recorded };
  };
}
