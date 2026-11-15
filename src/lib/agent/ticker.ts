import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { log } from "@/lib/log/logger";
import type { Db } from "@/lib/domain/db";
import { deliverDue, pruneDeliveries } from "./deliver";
import { agentAccessOn } from "./keys";
import { runRoutines } from "./routines";

/**
 * D-103. Once a minute: queue what's due, post it, and prune the outbox. Nothing runs while
 * AGENT_ACCESS is off, so the one switch closes the endpoint and the wake-ups together.
 * Deliveries wait in the outbox across a restart; a wake-up older than a day is dropped.
 */

export const TICK_MS = 60_000;
let running = false;
let lastPrune = 0;

export async function tick(db: Db, now = new Date()): Promise<void> {
  if (running || !agentAccessOn()) return;
  running = true;
  try {
    runRoutines(db, now);
    await deliverDue(db, now);
    if (now.getTime() - lastPrune > 6 * 3_600_000) {
      pruneDeliveries(db, now);
      lastPrune = now.getTime();
    }
    backgroundRunWorked(db, "agent_routines", now);
  } catch (err) {
    log.error("agent", "routines tick failed", { err });
    backgroundRunFailed(db, "agent_routines", err, now);
  } finally {
    running = false;
  }
}

export function startAgentTicker(getDb: () => Db): void {
  const timer = setInterval(() => void tick(getDb()), TICK_MS);
  timer.unref();
}
