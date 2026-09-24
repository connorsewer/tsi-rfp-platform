import { eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { classifyIntake, findDuplicateCandidates } from "./intake";

/**
 * Audit I-01. Mail is read as it arrives: each new intake item is classified in the
 * background (fast tier, one call) so the person opens a suggestion to confirm rather than a
 * button to press. The outcome still waits for a person (AGENTS.md rule 12). A refused provider
 * is recorded on the item as usual and routing carries on by hand.
 *
 * One process serves the site, so an in-memory set is enough to keep two requests from
 * classifying the same item at once. Items run one after another, never in parallel.
 */
const inFlight = new Set<string>();

export function isClassifying(intake_event_id: string): boolean {
  return inFlight.has(intake_event_id);
}

/** Starts classifying these items without waiting. Items already read, decided or running are skipped. */
export function classifyInBackground(db: Db, gateway: AiGateway, intake_event_ids: readonly string[], onDone?: () => void): void {
  const todo = intake_event_ids.filter((id) => !inFlight.has(id));
  if (todo.length === 0) return;
  for (const id of todo) inFlight.add(id);
  void (async () => {
    for (const id of todo) {
      try {
        const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, id)).get();
        if (!row || row.review_outcome || row.classification !== "unclassified") continue;
        await classifyIntake(db, gateway, id, `intake-${id}`);
        findDuplicateCandidates(db, id);
      } catch {
        // classifyIntake records a provider failure itself; anything else leaves the item unclassified.
      } finally {
        inFlight.delete(id);
      }
    }
    onDone?.();
  })();
}
