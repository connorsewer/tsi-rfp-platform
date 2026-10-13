import { AsyncLocalStorage } from "node:async_hooks";
import { VIA, type Via } from "./enums";

/**
 * D-182 and WO-ask step 0b. Who the work in progress is for: the person, agent or system its
 * model calls are charged to (`ai_runs.spend_owner`), and how the act arrived (`via`).
 *
 * It travels with the work instead of through every call: `runAction` sets it for the person an
 * act runs for, an agent's op for the agent, and the job queue for each run from the run's own
 * row. Work with nobody named is the system's (extraction, the portal watch, intake, CRM sync, the
 * app's own checks), so a run a person's press only set off is never charged to them by accident.
 */
export interface Charge {
  /** A person's `actor_id`, `agent.<name>`, or `system`. */
  owner: string;
  via: Via | null;
  /** The Ask turn an act runs in, so every event it writes names the turn whatever its own correlation id (Undo this turn). */
  turn_id?: string;
  /** The act ran in a conversation that read text from outside TSI (WO-ask step 2, D-181). */
  marked?: true;
  /** The Ask tool call the act runs for (its key, `<turn>:<call id>`, and the act), so a Retry can find what a lost step did from its events (S2d). */
  call?: { id: string; act: string };
  /** An outside agent's person: the actor id of whom its key acts for, named on every event its work writes (S2f, D-189). */
  for?: string;
  /** WO-ask step 3: an always-human act pressed on Ask's card, and whether its reason was typed or picked from the act's list. Every event it writes says which. */
  rationale_from?: "typed" | "list";
  /** WO-ask step 3 (2c): words that are the record, pressed on Ask's card: the card, the record its words came from, and the fields the person changed. */
  wording?: Wording;
}

/** Where an always-human card's wording came from (2c, review H2b): the card, its source (a record's id, or "message"), and what the person changed. */
export type Wording = { card: string; source: string | null; edited: readonly string[] };

export const SYSTEM_OWNER = "system";
const SYSTEM_WORK: Charge = Object.freeze({ owner: SYSTEM_OWNER, via: null });

const store = new AsyncLocalStorage<Charge>();

/** Who the work running now is charged to. Outside any act or run, the system. */
export function currentCharge(): Charge {
  return store.getStore() ?? SYSTEM_WORK;
}

/** The charge for an act a principal runs: the person, how it arrived, and the Ask turn, mark and tool call when it has them. */
export function chargeOf(p: { actor_id: string; via: Via; turn_id?: string; marked?: true; call?: { id: string; act: string }; on_behalf_of?: string; rationale_from?: "typed" | "list"; wording?: Wording }): Charge {
  return {
    owner: p.actor_id,
    via: p.via,
    ...(p.turn_id ? { turn_id: p.turn_id } : {}),
    ...(p.marked ? { marked: true as const } : {}),
    ...(p.turn_id && p.call ? { call: { id: p.call.id, act: p.call.act } } : {}),
    ...(p.on_behalf_of ? { for: p.on_behalf_of } : {}),
    ...(p.rationale_from ? { rationale_from: p.rationale_from } : {}),
    ...(p.wording ? { wording: p.wording } : {}),
  };
}

/** Runs `work`, and everything it starts and awaits, charged to `charge`. */
export function chargeTo<T>(charge: Charge, work: () => T): T {
  return store.run(charge, work);
}

/** A person, as opposed to the system or an agent. People share the 75% of the pool (D-182). */
export const isPerson = (owner: string) => owner !== SYSTEM_OWNER && !owner.startsWith("agent.");

/**
 * The person whose Ask turn the work running now belongs to, or null outside one. Work a person set
 * off from a turn (Draft all pressed on its card) is written as theirs, so Undo this turn and
 * Activity find it (WO-ask S2d-2).
 */
export function turnPerson(): string | null {
  const c = currentCharge();
  return c.turn_id && isPerson(c.owner) ? c.owner : null;
}

/** The payload fields of a run charged to someone. */
export type ChargeFields = {
  spend_owner: string;
  via: Via | null;
  turn_id?: string;
  marked?: true;
};

/** The fields a job's payload carries when a person or agent started it and it is charged to them, with the Ask turn and mark when it has them. */
export function chargeFields(charge: Charge): ChargeFields {
  return { spend_owner: charge.owner, via: charge.via, ...(charge.turn_id ? { turn_id: charge.turn_id } : {}), ...(charge.marked ? { marked: true as const } : {}) };
}

/**
 * D-182. The payload fields for a run a person starts and pays for (Draft all, Apply the drafting
 * notes, Make answers agree): the person, and how their act arrived, a page's button unless the
 * act in progress says otherwise. Started by their act in an Ask turn, the run carries the turn
 * and its mark, so what it writes is the turn's and Undo this turn finds it (WO-ask S2d-2).
 */
export function chargedToStarter(actor_id: string): ChargeFields {
  const now = currentCharge();
  const theirs = now.owner === actor_id;
  return chargeFields({ owner: actor_id, via: now.via ?? "button", ...(theirs && now.turn_id ? { turn_id: now.turn_id } : {}), ...(theirs && now.marked ? { marked: true as const } : {}) });
}

/** Who a background run is charged to: what its payload declares, else the system. A turn and mark come only with an owner. */
export function chargeOfPayload(payload: Record<string, unknown> | null | undefined): Charge {
  const owner = typeof payload?.spend_owner === "string" ? payload.spend_owner.trim() : "";
  if (!owner) return SYSTEM_WORK;
  const via = (VIA as readonly unknown[]).includes(payload?.via) ? (payload!.via as Via) : null;
  const turn_id = typeof payload?.turn_id === "string" && payload.turn_id ? payload.turn_id : null;
  return { owner, via, ...(turn_id ? { turn_id } : {}), ...(turn_id && payload?.marked === true ? { marked: true as const } : {}) };
}
