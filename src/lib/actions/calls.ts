import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { action_calls } from "@/lib/domain/schema";
import type { Principal } from "./principal";
import { isActionRefusal, refuse, type ActionRefusal } from "./refusal";

/**
 * WO-ask step 0b (H2). A tool call writes once. Each call carries an idempotency key made from its
 * turn and its number, so when Ask retries a step, or an agent resends a request, the call that
 * already ran answers with its first result and nothing runs again.
 *
 * A refusal is not kept: it wrote nothing, so the same call runs once whatever refused it has
 * changed. A result is kept as JSON, so a replay reads what the first call returned, as data.
 *
 * A caller can keep what it made of the result in the same row (`keep`): Ask keeps the tool result
 * the model read, so a Retry after the step was lost puts the call back from this one row (S2d).
 */

/** Marks a row that holds an outcome beside the act's own result. */
const KEPT = "#kept";
type Kept = { [KEPT]: true; ran: unknown; outcome: unknown };
const isKept = (stored: unknown): stored is Kept => !!stored && typeof stored === "object" && (stored as Record<string, unknown>)[KEPT] === true;

/** The act's own result in a kept row, whether or not an outcome was kept beside it. */
export const keptResult = (stored: unknown): unknown => (isKept(stored) ? stored.ran : stored);

/** What the caller made of the result, kept in the same row (`keep`), or undefined when nothing was. */
export const keptOutcome = (stored: unknown): unknown => (isKept(stored) ? stored.outcome : undefined);

const inFlight = new Map<string, { action: string; actor_id: string; done: Promise<unknown> }>();

const otherCall = () => refuse("invalid_input", "That call id belongs to a different call. Give each tool call its own id.");

export async function once<R>(
  db: Db,
  call: { key: string; action: string; principal: Principal },
  run: () => Promise<R | ActionRefusal>,
  keep?: (result: R) => unknown,
): Promise<R | ActionRefusal> {
  const { key, action } = call;
  const actor_id = call.principal.actor_id;

  const kept = db.select().from(action_calls).where(eq(action_calls.idempotency_key, key)).get();
  if (kept) return kept.action === action && kept.actor_id === actor_id ? (keptResult(kept.result) as R) : otherCall();

  // The first call is still running: a resend waits for it rather than starting a second.
  const running = inFlight.get(key);
  if (running) return running.action === action && running.actor_id === actor_id ? (running.done as Promise<R | ActionRefusal>) : otherCall();

  const done = (async () => {
    const result = await run();
    if (!isActionRefusal(result)) {
      const stored: unknown = keep ? ({ [KEPT]: true, ran: result ?? null, outcome: keep(result) } satisfies Kept) : (result ?? null);
      db.insert(action_calls).values({ idempotency_key: key, action, actor_id, correlation_id: call.principal.correlation_id, result: stored }).onConflictDoNothing().run();
    }
    return result;
  })();
  inFlight.set(key, { action, actor_id, done });
  try {
    return await done;
  } finally {
    inFlight.delete(key);
  }
}
