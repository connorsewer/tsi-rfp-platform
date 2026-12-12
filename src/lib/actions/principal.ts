import { eq } from "drizzle-orm";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { VIA, type Via } from "@/lib/domain/enums";
import type { Wording } from "@/lib/domain/charge";
import { accounts } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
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

type JobLike = { payload: Record<string, unknown>; correlation_id: string };
type Account = typeof accounts.$inferSelect;

/** Who a job's payload names, read from accounts now: nobody, a turned-off account, no account, or an account. */
type Starter = { kind: "none" } | { kind: "turned_off" } | { kind: "no_account"; actor_id: string } | { kind: "account"; actor_id: string; account: Account };

function starterOf(db: Db, payload: Record<string, unknown>): Starter {
  const actor_id = typeof payload.actor_id === "string" ? payload.actor_id.trim() : "";
  if (!actor_id) return { kind: "none" };
  const account = db.select().from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (!account) return { kind: "no_account", actor_id };
  return account.turned_off_at ? { kind: "turned_off" } : { kind: "account", actor_id, account };
}

/**
 * The person a background job acts for. A job has no request, so this never calls `currentMe()`:
 * it reads `actor_id` from the job's payload (where `chain/steps.ts` puts it), then reads that
 * person's account again, so a role changed or an account turned off since the press counts.
 * With sign-in off everyone is the demo actor, a super admin, as on the page (D-089).
 */
export function principalForJob(db: Db, job: JobLike): PrincipalResult {
  const via = (VIA as readonly unknown[]).includes(job.payload.via) ? (job.payload.via as Via) : "button";
  const starter = starterOf(db, job.payload);
  switch (starter.kind) {
    case "none":
      return refusal("job_no_actor");
    case "turned_off":
      return refusal("job_turned_off");
    case "no_account":
      if (signInOn()) return refusal("job_no_account");
      return { ok: true, principal: { person_id: starter.actor_id, actor_id: starter.actor_id, role: "super_admin", via, correlation_id: job.correlation_id } };
    case "account":
      return { ok: true, principal: { person_id: starter.account.person_id, actor_id: starter.actor_id, role: starter.account.role, via, correlation_id: job.correlation_id } };
  }
}

/**
 * D-609. Whether the queue must not start this run: only when the person who started it has been turned off since.
 * A job that names nobody, or a name with no account (a step Signet started itself), still runs: the queue is
 * not where a missing account is judged, and stopping those would stop Signet's own work.
 */
export function jobStopped(db: Db, job: JobLike): ActionRefusal | null {
  return starterOf(db, job.payload).kind === "turned_off" ? refusal("job_turned_off") : null;
}
