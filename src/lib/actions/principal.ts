import { eq } from "drizzle-orm";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import type { Via } from "@/lib/domain/enums";
import type { Wording } from "@/lib/domain/charge";
import { accounts } from "@/lib/domain/schema";
import type { ActionRefusal } from "./refusal";
import { refusal } from "./refusals";

/**
 * Who an action runs for. Every action runs for an explicit principal and never
 * reads the request itself, so a button, Ask and a background job all go through the same gate.
 * `person_id` is the People row; `actor_id` (`first.last`) is what events record.
 */
export interface Principal {
  person_id: string;
  actor_id: string;
  role: Role;
  via: Via;
  correlation_id: string;
  turn_id?: string;
  /** Ask is acting in a conversation that read text from outside TSI: its events say so. */
  marked?: true;
  /** The Ask tool call this act runs for, and the act: every event it writes names them, so Retry can find a call whose step was lost. */
  call?: ToolCall;
  /** For an outside agent (`via: "mcp"`), the actor id of the person its key acts for: every event the act writes names them (D-189). */
  on_behalf_of?: string;
  /** D-181 rule 12: an always-human act pressed on Ask's card, and whether the person typed their reason or picked it from the act's list. */
  rationale_from?: RationaleFrom;
  /** Words that are the record, pressed on Ask's card: every event the act writes names the card, its source and what the person changed. */
  wording?: Wording;
}

/** Where an always-human act's reason came from: typed by the person, or picked from the act's short list in code. */
export type RationaleFrom = "typed" | "list";

/** One Ask tool call: its idempotency key (`<turn>:<call id>`) and the act it ran. */
export type ToolCall = { id: string; act: string };

export type PrincipalResult = { ok: true; principal: Principal } | ActionRefusal;

type JobLike = { payload: Record<string, unknown> };

/** D-629. The person a background job acts for: the `actor_id` its payload names (`chain/steps.ts` puts it there), or null for a job Signet started itself. */
export function jobActor(job: JobLike): string | null {
  const actor_id = typeof job.payload.actor_id === "string" ? job.payload.actor_id.trim() : "";
  return actor_id || null;
}

/**
 * D-609. Whether the queue must not start this run: only when the person who started it has been turned off since.
 * A job that names nobody, or a name with no account (a step Signet started itself), still runs: the queue is
 * not where a missing account is judged, and stopping those would stop Signet's own work.
 */
export function jobStopped(db: Db, job: JobLike): ActionRefusal | null {
  const actor_id = jobActor(job);
  if (!actor_id) return null;
  const account = db.select({ off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  return account?.off ? refusal("job_turned_off") : null;
}
