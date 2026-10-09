import { eq } from "drizzle-orm";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { VIA, type Via } from "@/lib/domain/enums";
import { accounts } from "@/lib/domain/schema";
import { signInOn } from "@/lib/shell/actor";
import { refuse, type ActionRefusal } from "./refusal";

/**
 * Who an action runs for (WO-ask step 0a). Every action runs for an explicit principal and never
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
  /** Ask is acting in a conversation that read text from outside TSI: its events say so (WO-ask step 2). */
  marked?: true;
  /** The Ask tool call this act runs for, and the act: every event it writes names them, so Retry can find a call whose step was lost (S2d). */
  call?: ToolCall;
}

/** One Ask tool call: its idempotency key (`<turn>:<call id>`) and the act it ran. */
export type ToolCall = { id: string; act: string };

export type PrincipalResult = { ok: true; principal: Principal } | ActionRefusal;

/**
 * The person a background job acts for. A job has no request, so this never calls `currentMe()`:
 * it reads `actor_id` from the job's payload (where `chain/steps.ts` puts it), then reads that
 * person's account again, so a role changed or an account turned off since the press counts.
 * With sign-in off everyone is the demo actor, a super admin, as on the page (D-089).
 */
export function principalForJob(db: Db, job: { payload: Record<string, unknown>; correlation_id: string }): PrincipalResult {
  const actor_id = typeof job.payload.actor_id === "string" ? job.payload.actor_id.trim() : "";
  if (!actor_id) return refuse("not_allowed", "Nobody is named on this job, so it can't act for anyone. Start it again from the page.");
  const via = (VIA as readonly unknown[]).includes(job.payload.via) ? (job.payload.via as Via) : "button";
  const account = db.select().from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (account?.turned_off_at) return refuse("not_allowed", "The person who started this can't sign in any more, so it stopped. Someone who can should start it again.");
  if (!account) {
    if (signInOn()) return refuse("not_allowed", "The person who started this has no account, so it stopped. Someone who can sign in should start it again.");
    return { ok: true, principal: { person_id: actor_id, actor_id, role: "super_admin", via, correlation_id: job.correlation_id } };
  }
  return { ok: true, principal: { person_id: account.person_id, actor_id, role: account.role, via, correlation_id: job.correlation_id } };
}
