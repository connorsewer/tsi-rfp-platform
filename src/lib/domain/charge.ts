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
}

export const SYSTEM_OWNER = "system";
const SYSTEM_WORK: Charge = Object.freeze({ owner: SYSTEM_OWNER, via: null });

const store = new AsyncLocalStorage<Charge>();

/** Who the work running now is charged to. Outside any act or run, the system. */
export function currentCharge(): Charge {
  return store.getStore() ?? SYSTEM_WORK;
}

/** The charge for an act a principal runs: the person, how it arrived, and the Ask turn and mark when it has them. */
export function chargeOf(p: { actor_id: string; via: Via; turn_id?: string; marked?: true }): Charge {
  return { owner: p.actor_id, via: p.via, ...(p.turn_id ? { turn_id: p.turn_id } : {}), ...(p.marked ? { marked: true as const } : {}) };
}

/** Runs `work`, and everything it starts and awaits, charged to `charge`. */
export function chargeTo<T>(charge: Charge, work: () => T): T {
  return store.run(charge, work);
}

/** A person, as opposed to the system or an agent. People share the 75% of the pool (D-182). */
export const isPerson = (owner: string) => owner !== SYSTEM_OWNER && !owner.startsWith("agent.");

/** The fields a job's payload carries when a person or agent started it and it is charged to them. */
export function chargeFields(charge: Charge): { spend_owner: string; via: Via | null } {
  return { spend_owner: charge.owner, via: charge.via };
}

/**
 * D-182. The payload fields for a run a person starts and pays for (Draft all, Apply the drafting
 * notes, Make answers agree): the person, and how their act arrived, a page's button unless the
 * act in progress says otherwise.
 */
export function chargedToStarter(actor_id: string): { spend_owner: string; via: Via | null } {
  return chargeFields({ owner: actor_id, via: currentCharge().via ?? "button" });
}

/** Who a background run is charged to: what its payload declares, else the system. */
export function chargeOfPayload(payload: Record<string, unknown> | null | undefined): Charge {
  const owner = typeof payload?.spend_owner === "string" ? payload.spend_owner.trim() : "";
  if (!owner) return SYSTEM_WORK;
  const via = (VIA as readonly unknown[]).includes(payload?.via) ? (payload!.via as Via) : null;
  return { owner, via };
}
