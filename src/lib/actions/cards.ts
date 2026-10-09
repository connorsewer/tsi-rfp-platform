import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { askActsOn } from "@/lib/ask/flag";
import { UNTRUSTED_SOURCES, type UntrustedSource } from "@/lib/ask/untrusted";
import { decideProposed } from "@/lib/changes/proposed";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { accounts, ask_conversations, ask_turns, people, proposed_changes, rfp_opportunities } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { actorName } from "@/lib/shell/people";
import { sha256Hex } from "@/lib/text/hash";
import { once } from "./calls";
import { checkAction, refreshOf, runAction, type ActionDef, type ActionPreview, type Who } from "./define";
import { appendEvent } from "./events";
import { canonical } from "./preview";
import type { Principal } from "./principal";
import { isActionRefusal, refuse, type ActionRefusal } from "./refusal";
import { closedRefusal, movedOn, refusal } from "./refusals";
import { REGISTRY } from "./registry";

/**
 * WO-ask step 0b (H1, H2). A card is an act waiting for a person's press: a typed change, kept in
 * `proposed_changes` beside the text changes, with the input it will run, the preview it showed,
 * the versions that preview read, and a seal. The server makes every card (`mintCard`); the model
 * only asks for one, so it never draws a button. Every press goes through `press`, which draws the
 * preview again, refuses a version that moved, applies the person's edits, and runs the act for
 * the person pressing through `runAction`. The AI SDK's toolApproval is not used: its signature
 * breaks on an edit and it has no staleness check.
 *
 * A `show` act gets a card, and so does a `do` act with no reverse (step 2): D-181's do runs with
 * Undo, so one Undo this turn couldn't reverse waits for a person's press instead, and the card says
 * it can't be undone. A `confirm` card is the always-human form (AGENTS.md rule 12, DESIGN.md:326),
 * with its rationale and unpreselected choice, and arrives with it in step 3.
 */

export type Card = typeof proposed_changes.$inferSelect & { action: string };
export type Minted = { ok: true; card_id: string; says: string; from?: ActionPreview["from"] };
export type Pressed = { ok: true; message: string; refresh: string[]; result?: unknown; version?: number | null; target?: { target_type: string; target_id: string } };
/** `seen_version` is the version of an answer or entry the person read a text change against; an act card has none. */
export type PressInput = { card_id: string; decision: "accepted" | "rejected"; edits?: Record<string, unknown>; seen_version?: number };

type Sealed = Pick<Card, "proposed_change_id" | "action" | "action_input" | "preview" | "versions_read" | "created_by" | "batch_id" | "rfp_id">;
const sealOf = (c: Sealed) => sha256Hex(canonical([c.proposed_change_id, c.action, c.action_input, c.preview, c.versions_read, c.created_by, c.batch_id, c.rfp_id]));

/**
 * Whether an act can go on a card: a show act or a do act. A do act Undo this turn couldn't reverse
 * always goes on one (D-181's press rule); one it could reverse runs, unless a marked conversation
 * puts acts on cards (`ASK_ACTS_MARKED=cards`, `lib/ask/acts.ts`). A confirm act waits for step 3's
 * always-human form, and the line has no card. An act that proposes words never goes on one: the
 * proposal is itself what the person decides (`proposes`).
 */
export const cardable = (def: Pick<ActionDef, "class" | "proposes">) => !def.proposes && (def.class === "show" || def.class === "do");

const sameVersions = (a: Record<string, number | string> | null, b: Record<string, number | string>) => canonical(a ?? {}) === canonical(b);

/**
 * Makes a card for an act that goes on one (`cardable`): the input is checked as a run would check it (who, the closed
 * RFP), the preview drawn, and the card stored on the turn (its batch is the principal's
 * correlation id) with one `proposed_change.proposed` event. The same tool call sent again gets
 * the same card; `keep` keeps what the caller made of it beside the card's call.
 */
export async function mintCard<S extends z.ZodType>(
  db: Db,
  def: ActionDef<S, unknown>,
  principal: Principal,
  raw: unknown,
  opts: { idempotency_key?: string; reason?: string; keep?: (minted: Minted) => unknown } = {},
): Promise<Minted | ActionRefusal> {
  if (!cardable(def))
    throw new Error(`${def.name} is a ${def.class} act; only a show or do act gets a card${def.class === "confirm" ? " until the always-human form arrives (WO-ask step 3)" : ""}.`);
  if (!def.preview) throw new Error(`${def.name} has no preview, so it can't be put on a card.`);
  const preview = def.preview;

  const mint = async (): Promise<Minted | ActionRefusal> => {
    const checked = checkAction(def, principal, raw, db);
    if (!checked.ok) return checked;
    const input = checked.input as Record<string, unknown>;
    const drawn = await preview(checked.input, { db, principal });
    if (isActionRefusal(drawn)) return drawn;
    const card: Sealed = {
      proposed_change_id: randomUUID(),
      action: def.name,
      action_input: input,
      // Where the sentence's words came from when nobody at TSI wrote them, so the card can say so (oversight L2 on #384).
      preview: { says: drawn.says, shows: drawn.shows ?? null, ...(drawn.from ? { from: drawn.from } : {}) },
      versions_read: drawn.versions,
      created_by: principal.actor_id,
      batch_id: principal.correlation_id,
      rfp_id: def.rfp?.(checked.input) ?? null,
    };
    db.transaction((tx) => {
      tx.insert(proposed_changes)
        .values({
          ...card,
          source: "chat",
          target_type: "action",
          target_id: def.name,
          base_version: 0,
          base_text: "",
          current_version: 0,
          proposed_text: drawn.says,
          reason: opts.reason?.trim() || null,
          seal: sealOf(card),
        })
        .run();
      appendEvent(tx, principal, {
        rfp_id: card.rfp_id,
        event_type: "proposed_change.proposed",
        new_state: "pending",
        related_object_type: "proposed_change",
        related_object_id: card.proposed_change_id,
        metadata: { source: "chat", batch_id: card.batch_id, action: def.name, count: 1 },
      });
    });
    return { ok: true, card_id: card.proposed_change_id, says: drawn.says, ...(drawn.from ? { from: drawn.from } : {}) };
  };
  return opts.idempotency_key ? once(db, { key: opts.idempotency_key, action: def.name, principal }, mint, opts.keep) : mint();
}

const byName = (name: string): ActionDef | undefined => (Object.hasOwn(REGISTRY, name) ? (REGISTRY[name as keyof typeof REGISTRY] as unknown as ActionDef) : undefined);

/**
 * The card's maker, by name: from the roster when they have an account (whatever their id looks
 * like), else a `first.last` id read as a name (AGENTS.md), else no name at all, never an id
 * (oversight low on #435).
 */
function makerOf(db: Db, actor_id: string): string {
  const named = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get()?.name;
  return named ?? (/^[a-z]+\.[a-z]+$/.test(actor_id) ? actorName(actor_id) : "the person who asked for it");
}

/** Which request gate a press on this card needs: its act's `who`, so a super admin's act still asks for the admin password (D-075). */
export function pressGate(db: Db, card_id: string, lookup: (name: string) => ActionDef | undefined = byName): Who {
  const action = db.select({ action: proposed_changes.action }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card_id)).get()?.action;
  return (action && lookup(action)?.who) || "writer";
}

/**
 * Whether the card was made in a conversation its owner has shared with the RFP team (WO-ask step
 * 3). Only then may someone else press it. A card made outside a turn is never shared.
 */
function shared(db: Db, card: Pick<Card, "batch_id">): boolean {
  return !!db.select({ at: ask_conversations.shared_at }).from(ask_turns).innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id)).where(eq(ask_turns.turn_id, card.batch_id)).get()?.at;
}

/**
 * Whether the card's conversation has read text from outside TSI (WO-ask step 2, D-181). A press
 * runs the act as Ask ran it, so what it writes says so, as an act Ask runs itself does (S2d-2).
 */
function markedCard(db: Db, card: Pick<Card, "batch_id">): boolean {
  return !!db.select({ at: ask_conversations.marked_at }).from(ask_turns).innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id)).where(eq(ask_turns.turn_id, card.batch_id)).get()?.at;
}

/**
 * An act's own `{ ok: false }` in the one shape: it couldn't take the input the card gave it, and
 * says why in its own words. A plain `{ ok: false }` can't say whether the input or the record was
 * the trouble, so it reads as `invalid_input`; an act that knows the record moved on refuses with
 * `refuse("moved_on" | "stale_card", …)`, which passes through with its code and status.
 */
function refusalOf(result: unknown): ActionRefusal {
  if (isActionRefusal(result)) return result;
  const r = (result ?? {}) as { message?: unknown; error?: unknown };
  const said = [r.message, r.error].find((s): s is string => typeof s === "string" && s.trim() !== "");
  return said ? refuse("invalid_input", said) : refusal("card_bad_input");
}

/**
 * One press on a card, for the person pressing. Every refusal has the one shape, with a code. A
 * text change goes to `decideProposed` against the version the person read it against (the
 * review sends it; else the one it was proposed on), exactly as one change on the page does, owner rule included: a proposed change to an answer is the RFP's, as
 * on the review page, so any writer may decide one whoever's turn proposed it. An act card is its
 * maker's. An act is checked in order: the card is still
 * pending, it is the presser's own card (or its conversation is shared), it is still sealed as
 * made, the person may run it, the preview drawn again read the same versions (else `moved_on`),
 * and the edits touch only fields the card offers. Then it runs through `runAction`. The card's
 * maker presses on the card's turn, so their Undo this turn finds what it wrote; anyone else
 * presses on their own correlation id, so the maker's Undo never reverses someone else's act. A
 * run that refuses leaves the card waiting. `gateway` is the app's unless an eval run stores or
 * replays the model calls the act sets off (Draft all's drafts).
 */
export async function press(db: Db, principal: Principal, body: PressInput, lookup: (name: string) => ActionDef | undefined = byName, gateway?: AiGateway): Promise<Pressed | ActionRefusal> {
  const row = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, body.card_id)).get();
  if (!row) return refusal("card_gone");
  if (row.decision !== "pending") return refusal("card_decided", { decision: row.decision });
  // A press is a person's: an outside agent, a task or a routine never presses a card (D-181).
  if (principal.via !== "ask" && principal.via !== "button") return refusal("card_not_person");
  if (principal.role !== "writer" && principal.role !== "super_admin") return refusal("role_writer");

  if (row.action === null) {
    const text = typeof body.edits?.text === "string" ? body.edits.text : undefined;
    const decided = await chargeTo(chargeOf(principal), async () =>
      decideProposed(db, {
        change_id: row.proposed_change_id,
        decision: body.decision,
        actor_id: principal.actor_id,
        edited_text: text,
        // The version the review showed them (its newer words, when the answer moved on), else the one it was proposed on.
        seen_version: body.seen_version ?? row.current_version,
        who: { ids: [principal.person_id, principal.actor_id], role: principal.role },
      }),
    );
    if (!decided.ok) return refuse(decided.code ?? "invalid_input", decided.message);
    return { ok: true, message: decided.message, refresh: [row.rfp_id ? `/rfps/${row.rfp_id}` : "/content"], version: decided.version, target: decided.target };
  }

  const card = row as Card;
  const mine = card.created_by === principal.actor_id;
  if (!mine && !shared(db, card)) return refusal("card_not_mine", { owner: makerOf(db, card.created_by) });
  // The maker presses on the card's turn, so every event the press writes names that turn, as an act Ask ran does (oversight L1 on #381),
  // and a card from a conversation that read outside text says so on what it writes, whoever presses it.
  const turned: Principal = mine ? { ...principal, correlation_id: card.batch_id, turn_id: card.batch_id } : principal;
  const on: Principal = markedCard(db, card) ? { ...turned, marked: true } : turned;
  if (card.seal !== sealOf(card)) return refusal("card_sealed");
  const def = lookup(card.action);
  if (!def || !cardable(def)) return refusal("card_uncardable");
  const input = card.action_input ?? {};

  const decide = (decision: "accepted" | "rejected") =>
    db
      .update(proposed_changes)
      .set({ decision, decided_by: principal.actor_id, decided_at: new Date().toISOString() })
      .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
      .run().changes === 1;
  // A press that lost the race to another says what the card became, read again: dismissed or pressed (oversight low on #435).
  const lost = () => refusal("card_decided", { decision: db.select({ d: proposed_changes.decision }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card.proposed_change_id)).get()?.d ?? "accepted" });
  const record = (decision: "accepted" | "rejected", metadata: Record<string, unknown> = {}) =>
    chargeTo(chargeOf(on), () => appendEvent(db, on, {
      rfp_id: card.rfp_id,
      event_type: decision === "accepted" ? "proposed_change.accepted" : "proposed_change.rejected",
      previous_state: "pending",
      new_state: decision,
      related_object_type: "proposed_change",
      related_object_id: card.proposed_change_id,
      metadata: { source: card.source, batch_id: card.batch_id, action: card.action, ...metadata },
    }));

  // Leaving a card changes nothing, so it needs no more than a person who can write.
  if (body.decision === "rejected") {
    if (!decide("rejected")) return lost();
    record("rejected");
    return { ok: true, message: "Left as it was.", refresh: refreshOf(def, input as z.output<z.ZodType>) };
  }

  const checked = checkAction(def, principal, input, db);
  if (!checked.ok) return checked;
  const now = await def.preview?.(checked.input, { db, principal });
  // A preview that can't be drawn now (the record is gone, or the act would change nothing) is a card that moved on.
  if (now && isActionRefusal(now)) return refuse("moved_on", now.message);
  if (!now || !sameVersions(card.versions_read, now.versions)) return refusal("card_moved_on", { what: movedOn(card.versions_read, now?.versions) });

  const edits = body.edits ?? {};
  const changed = Object.keys(edits).filter((k) => canonical(edits[k]) !== canonical(input[k]));
  const offered: readonly string[] = def.editable ?? [];
  const fixed = changed.filter((k) => !offered.includes(k));
  if (fixed.length) return refusal("card_fixed");
  const edited = { ...input, ...edits };

  if (!decide("accepted")) return lost();
  let result: unknown;
  try {
    result = await runAction(def, on, edited, { db, ...(gateway ? { gateway } : {}) });
  } catch (err) {
    reopen(db, card.proposed_change_id);
    throw err;
  }
  const failed = isActionRefusal(result) || (result as { ok?: unknown } | null)?.ok === false;
  if (failed) {
    reopen(db, card.proposed_change_id);
    return refusalOf(result);
  }
  record("accepted", { edited: changed });
  const said = (result as { message?: unknown } | null)?.message;
  return { ok: true, message: typeof said === "string" ? said : "Done.", refresh: refreshOf(def, edited as z.output<z.ZodType>), result };
}

/**
 * Dismisses every act card a turn left waiting (Undo this turn, WO-ask step 2), so nothing from an
 * undone turn can be pressed later. Each is left as a press of Dismiss leaves it, with its own event,
 * which names the turn undone. Returns how many it dismissed.
 */
export function leaveTurnCards(db: Db, principal: Principal, turn_id: string): number {
  const waiting = db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.batch_id, turn_id), isNotNull(proposed_changes.action), eq(proposed_changes.decision, "pending")))
    .all();
  let left = 0;
  for (const card of waiting) {
    const decided = db
      .update(proposed_changes)
      .set({ decision: "rejected", decided_by: principal.actor_id, decided_at: new Date().toISOString() })
      .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
      .run().changes;
    if (!decided) continue;
    appendEvent(db, principal, {
      rfp_id: card.rfp_id,
      event_type: "proposed_change.rejected",
      previous_state: "pending",
      new_state: "rejected",
      related_object_type: "proposed_change",
      related_object_id: card.proposed_change_id,
      metadata: { source: card.source, batch_id: card.batch_id, action: card.action, undoes_turn: turn_id },
    });
    left++;
  }
  return left;
}

/** A run that refused or failed leaves the card waiting, for the person to press again or leave. */
function reopen(db: Db, card_id: string) {
  db.update(proposed_changes)
    .set({ decision: "pending", decided_by: null, decided_at: null })
    .where(and(eq(proposed_changes.proposed_change_id, card_id), eq(proposed_changes.decision, "accepted")))
    .run();
}

/** An act card as the Ask panel draws it (WO-ask step 2): its sentence, its one button, and whether this person may press it now. */
export interface CardView {
  id: string;
  /** The act's title, which names the card's one button. */
  title: string;
  /** What pressing it does, as the card was made. */
  says: string;
  undo: ActionDef["undo"];
  /** What stays once it runs, beside "Can't be undone"; null for an act Undo this turn reverses. */
  lasting: string | null;
  /** Where words in `says` came from when nobody at TSI wrote them, in the app's words ("an RFP's own files"). */
  source: string | null;
  decision: Card["decision"];
  /** Why this person can't press it now, in the app's words; null when they can. */
  held: string | null;
}

/** The outside source a card's stored preview names, in the app's words, when it names a known one. */
function sourceOf(preview: unknown): string | null {
  const from = (preview as { from?: unknown } | null)?.from;
  return typeof from === "string" && Object.hasOwn(UNTRUSTED_SOURCES, from) ? UNTRUSTED_SOURCES[from as UntrustedSource].says : null;
}

/**
 * The act cards the given turns made, by id, for the person reading them: the panel draws each one
 * under the turn that made it. A card's turn is its batch, so a card from any other turn is never
 * read here. The press still checks everything again; `held` only spares a button that would refuse.
 */
export function cardViews(db: Db, principal: Principal, turn_ids: readonly string[], lookup: (name: string) => ActionDef | undefined = byName): Record<string, CardView> {
  if (!turn_ids.length) return {};
  const rows = db
    .select()
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...turn_ids]), isNotNull(proposed_changes.action)))
    .all() as Card[];
  const out: Record<string, CardView> = {};
  const states = new Map<string, string | undefined>();
  const closedState = (rfp_id: string) => {
    if (!states.has(rfp_id)) states.set(rfp_id, db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s);
    return states.get(rfp_id);
  };
  for (const row of rows) {
    const def = lookup(row.action);
    const held =
      row.decision !== "pending"
        ? null
        : (!def || !cardable(def)
            ? refusal("card_uncardable")
            : !askActsOn()
              ? refusal("ask_acts_off")
              : principal.role !== "writer" && principal.role !== "super_admin"
                ? refusal("role_writer")
                : def.who === "super_admin" && principal.role !== "super_admin"
                  ? refusal("role_super_admin")
                  : row.created_by !== principal.actor_id && !shared(db, row)
                    ? refusal("card_not_mine", { owner: makerOf(db, row.created_by) })
                    : row.rfp_id && isClosed(closedState(row.rfp_id))
                      ? closedRefusal(closedState(row.rfp_id))
                      : null
          )?.message ?? null;
    out[row.proposed_change_id] = {
      id: row.proposed_change_id,
      title: def?.title ?? "Make this change",
      says: row.preview?.says ?? row.proposed_text,
      undo: def?.undo ?? "none",
      lasting: def?.undo === "none" ? (def.lasting ?? null) : null,
      source: sourceOf(row.preview),
      decision: row.decision,
      held,
    };
  }
  return out;
}
