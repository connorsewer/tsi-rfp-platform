import { eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { classifyIntake, flagDuplicates } from "./intake";

/**
 * Each new intake item is classified in the background, so a person confirms a suggestion. The
 * outcome still waits for a person (AGENTS.md rule 12). One process serves the site, so an
 * in-memory set keeps two requests from classifying one item; items run one at a time.
 */
const inFlight = new Set<string>();

export function isClassifying(intake_event_id: string): boolean {
  return inFlight.has(intake_event_id);
}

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
        flagDuplicates(db, id);
      } catch {
        // classifyIntake records a provider failure itself; anything else leaves the item unclassified.
      } finally {
        inFlight.delete(id);
      }
    }
    onDone?.();
  })();
}
