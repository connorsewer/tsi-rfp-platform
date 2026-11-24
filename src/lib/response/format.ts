import { and, asc, eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { workflow_events } from "@/lib/domain/schema";
import { cleanFormat, TEMPLATE_FORMAT, type DocumentFormat } from "@/lib/export/format/format";

/**
 * D-575. The RFP's document format: the one source every response document takes its format from,
 * unless that document overrides it (the outline's documents, a later PR). Each change is a
 * `response.format_set` event that holds the whole format, so the newest one that stands is the
 * format, and Undo takes a change back by cancelling it (`withoutReversed`). No table, no migration.
 *
 * `by` says who set it: a person, or Signet reading the RFP. Signet only fills it in while no
 * person has set it, so Read again never writes over a person's choice.
 */

export const FORMAT_EVENT = "response.format_set" as const;

export type FormatSetBy = "person" | "signet";

export type RfpFormat = {
  format: DocumentFormat;
  /** Who set it; null while nobody has, so the brand templates print as they are. */
  by: FormatSetBy | null;
  at: string | null;
};

const formatEvents = (db: Db, rfp_id: string): WorkflowEventRow[] =>
  db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, FORMAT_EVENT)))
    .orderBy(asc(workflow_events.sequence))
    .all() as WorkflowEventRow[];

type FormatMeta = { format?: unknown; by?: unknown };

/** The RFP's format as it stands. */
export function rfpFormat(db: Db, rfp_id: string): RfpFormat {
  const standing = withoutReversed(formatEvents(db, rfp_id)).at(-1);
  if (!standing) return { format: TEMPLATE_FORMAT, by: null, at: null };
  const m = (standing.metadata ?? {}) as FormatMeta;
  return { format: cleanFormat(m.format), by: m.by === "signet" ? "signet" : "person", at: standing.event_at };
}

/** Sets the RFP's format. A change to the same format writes nothing. Signet never writes over a person's choice. */
export function setRfpFormat(
  db: Db,
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  input: { rfp_id: string; format: DocumentFormat; by: FormatSetBy; said_in?: string[] },
): { ok: boolean; changed: boolean; message: string } {
  const now = rfpFormat(db, input.rfp_id);
  if (input.by === "signet" && now.by === "person") return { ok: true, changed: false, message: "A person set this RFP's format, so it stays." };
  const format = cleanFormat(input.format);
  if (JSON.stringify(format) === JSON.stringify(now.format) && now.by === input.by) return { ok: true, changed: false, message: "The format is already set that way." };
  appendEvent(db, principal, {
    rfp_id: input.rfp_id,
    event_type: FORMAT_EVENT,
    related_object_type: "rfp",
    related_object_id: input.rfp_id,
    metadata: { format, before: now.format, by: input.by, ...(input.said_in?.length ? { said_in: input.said_in } : {}) },
  });
  return { ok: true, changed: true, message: "Saved the document format." };
}

/**
 * Undo of a format change: it runs while that change is still the format, and appends a reverse
 * that cancels it, so the change before it stands again. A change made since stays.
 */
const reverseFormatSet: Reverser = (db, e, by) => {
  if (!e.rfp_id) return { ok: false, why: "That RFP is gone, so there is nothing to put back." };
  if (withoutReversed(formatEvents(db, e.rfp_id)).at(-1)?.event_id !== e.event_id) return { ok: false, why: "The document format was changed again since, so it stays as it is now." };
  const before = cleanFormat(((e.metadata ?? {}) as { before?: unknown }).before);
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: FORMAT_EVENT,
    reason: by.reason ?? UNDID,
    related_object_type: "rfp",
    related_object_id: e.rfp_id,
    metadata: { format: before, by: "person", ...reverses(e, by) },
  });
  return { ok: true };
};

export const FORMAT_REVERSERS = {
  [FORMAT_EVENT]: reverseFormatSet,
} satisfies Record<string, Reverser>;
