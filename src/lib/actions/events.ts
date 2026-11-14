import type { Db } from "@/lib/domain/db";
import { VIA, type Via } from "@/lib/domain/enums";
import { recordEvent, type WorkflowEventInput, type WorkflowEventRow } from "@/lib/domain/events";
import type { Tx } from "@/lib/domain/tx";
import type { Principal } from "./principal";

/**
 * The event writer for definitions: who acted, which act it belongs to and
 * how it arrived all come from the principal, so a definition names only what happened. An
 * outside agent acts as an integration (AGENTS.md); everyone else as a user.
 */
export function appendEvent(
  db: Db | Tx,
  /** Only who, how and under which correlation: an edit with no full principal (D-521's set aside) passes these three. */
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  event: Omit<WorkflowEventInput, "actor_type" | "actor_id" | "correlation_id" | "via">,
): WorkflowEventRow {
  return recordEvent(db, {
    ...event,
    actor_type: principal.via === "mcp" ? "integration" : "user",
    actor_id: principal.actor_id,
    correlation_id: principal.correlation_id,
    via: principal.via,
  });
}

/** How an event's act arrived, from its stored field. Never from the correlation id: Library search mints `ask-` ids too. */
export function viaOf(event: Pick<WorkflowEventRow, "metadata">): Via | null {
  const via = (event.metadata as { via?: unknown } | null)?.via;
  return (VIA as readonly unknown[]).includes(via) ? (via as Via) : null;
}
