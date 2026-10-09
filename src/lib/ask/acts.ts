import { tool, type ToolSet } from "ai";
import { cardable, mintCard } from "@/lib/actions/cards";
import { refreshOf, runAction, type ActionDef, type Who } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { definitions } from "@/lib/actions/registry";
import type { Db } from "@/lib/domain/db";
import { askActsOn, markedActsOnCards } from "./flag";
import { isMarked } from "./store";
import { outside, sourcesIn, type Outside } from "./untrusted";
import type { TurnMemo } from "./view";

/**
 * WO-ask step 2: Ask's acts, as tools made from the action definitions (`toolsFor`), so Ask runs
 * exactly what the page's button runs, under the person's own role, and nothing else. Only while
 * Ask may act (`askActsOn`, staging first), and only for a person who can write.
 *
 * D-181's press rule: a do act with no reverse is never run by Ask; it is drawn as a card the person
 * presses. So Ask runs an act itself only when Undo this turn can reverse it (`undo: "reversed"`).
 * Every other do act, and every show act, goes on a card: the act still runs exactly as defined, but
 * a person pressed it. A card needs a preview, so an act without one has no tool yet. Confirm acts
 * wait for step 3's always-human card, and line acts have no tool: Ask takes the person to the page.
 *
 * A conversation that has read text from outside TSI (marked) still acts, and every event says so
 * (`marked: true`); with `ASK_ACTS_MARKED=cards` it puts every act on a card instead.
 *
 * Every call carries an idempotency key, the turn and its call id, so a retried step writes once.
 * The turn's memo is cleared before and after each act, so a page read after it sees what it did.
 */

/** How Ask may take an act: run it, put it on a card for the person to press, or not at all. */
export type ActWay = "runs" | "card" | null;

export function actWay(def: Pick<ActionDef, "class" | "undo" | "preview">): ActWay {
  if (def.class === "do" && def.undo === "reversed") return "runs";
  // A card shows what pressing does before anyone presses it, so an act needs a preview to go on one.
  if (cardable(def) && def.preview) return "card";
  return null;
}

/** Whether Ask may act for this person at all: its acts are on, and they can write. */
export const mayAct = (principal: Pick<Principal, "role">) => askActsOn() && (principal.role === "writer" || principal.role === "super_admin");

const mayRun = (who: Who, role: Principal["role"]) => role === "super_admin" || (who === "writer" && role === "writer");

/** What the model reads when an act refuses: the person's words, the code, and how to go on. */
const FIX: Partial<Record<ActionRefusal["code"], string>> = {
  invalid_input: "Read the page again for the right ids and values, then call it once more.",
  not_allowed: "Tell the person why, and who can, and open the page where it's done.",
  rfp_closed: "Tell the person the RFP is closed. Nothing on it changes unless a super admin reopens it.",
  moved_on: "Read the page again: something changed since you read it.",
  stale_card: "Read the page again, then ask for a fresh card.",
  blocked_claim: "Leave out the claim TSI can't make, and tell the person why.",
};

const RUNS = "It runs as soon as you call it, as the person, and Undo this turn reverses it. Say what you did.";
const CARD = (def: ActionDef) =>
  `It doesn't run: it puts a card in the conversation saying what it will do, and runs only if the person presses it${def.undo === "none" ? ". The card says it can't be undone" : ""}. Say what it will do, never that it is done.`;

/**
 * What this turn's reads have brought back from outside TSI (oversight M1 on #381). The conversation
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
}

/** One act tool's result, as the model and the saved turn see it. */
export type ActResult =
  | { ok: false; code: string; error: string; fix: string }
  | { ok: true; card: { id: string; says: string | Outside | null; undo: ActionDef["undo"] }; waits: string }
  | { ok: true; did: string; said: string | null; undo: ActionDef["undo"]; opens: string | null; recorded: { turn_id: string; via: "ask"; marked?: true } };

/** The act tools for one turn: one per definition the person's role may run and Ask may take (`actWay`). */
export function toolsFor(ctx: ActContext): ToolSet {
  const out: ToolSet = {};
  if (!mayAct(ctx.principal)) return out;
  for (const def of ctx.defs ?? definitions()) {
    const way = actWay(def);
    if (!way || !def.describe || !mayRun(def.who, ctx.principal.role)) continue;
    out[def.name] = tool<unknown, ActResult, Record<string, unknown>>({
      description: `${def.describe} ${way === "runs" ? RUNS : CARD(def)}`,
      inputSchema: def.input,
      execute: async (input, { toolCallId }) => {
        ctx.memo.clear();
        try {
          return await act(ctx, def, way, input, `${ctx.turn_id}:${toolCallId}`);
        } finally {
          ctx.memo.clear();
        }
      },
    });
  }
  return out;
}

async function act(ctx: ActContext, def: ActionDef, way: "runs" | "card", input: unknown, idempotency_key: string): Promise<ActResult> {
  // Read when the act is called: an earlier step may have read a buyer's file and marked the conversation,
  // and a read in this same step marks it only once the step is saved, so its own result counts too.
  const marked = (await ctx.outside?.seen()) || isMarked(ctx.db, ctx.conversation_id);
  const principal: Principal = marked ? { ...ctx.principal, marked: true } : ctx.principal;
  const carded = way === "card" || (marked && markedActsOnCards());
  const failed = (r: ActionRefusal): ActResult => ({ ok: false, code: r.code, error: r.message, fix: FIX[r.code] ?? "Tell the person what stopped it." });

  if (carded) {
    if (!def.preview) return failed(refuse("not_allowed", "This conversation read text from outside TSI, so Ask puts its changes on cards, and this one has no card yet. Make this change on the page."));
    const minted = await mintCard(ctx.db, def, principal, input, { idempotency_key });
    if (isActionRefusal(minted)) return failed(minted);
    // A card's sentence can carry a buyer's words (a form's name), which Ask reads labelled, as on the page.
    const says = minted.from ? outside(minted.from, minted.says) : minted.says;
    return { ok: true, card: { id: minted.card_id, says, undo: def.undo }, waits: "The person presses the card to run it. Say what it will do; don't say it is done." };
  }

  let ran: unknown = input;
  const result = await runAction(def, principal, input, { db: ctx.db, idempotency_key, ran: (parsed) => (ran = parsed) });
  if (isActionRefusal(result)) return failed(result);
  const said = result as { ok?: boolean; message?: string } | null;
  if (said && said.ok === false) return failed(refuse("invalid_input", said.message ?? `${def.title} didn't run.`));
  return {
    ok: true,
    did: def.title,
    said: said?.message ?? null,
    undo: def.undo,
    opens: refreshOf(def, ran as never)[0] ?? null,
    // Every event the act wrote carries the turn in its metadata, whatever its own correlation id (lib/domain/events.ts).
    recorded: { turn_id: ctx.turn_id, via: "ask", ...(marked ? { marked: true as const } : {}) },
  };
}
