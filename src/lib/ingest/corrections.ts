import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { VERSION_STATUS } from "@/lib/domain/enums";
import { package_items, workflow_events } from "@/lib/domain/schema";
import { DOCUMENT_TYPES } from "./document-types";
import { validRound } from "./file-roles";
import { withoutReversed } from "@/lib/actions/reverse";
import { recordEvent } from "@/lib/domain/events";
import { followTermsScope } from "@/lib/extract/terms-scope";

/**
 * The inventory (AI-TASK-002) types each package file:
 * document type, version and whether it's required for the response. A person corrects any
 * of the three in place. There is no confirmed_by column on package_items, so the record of
 * a correction is its `package_item.corrected` event, and the inventory reads those events
 * and leaves a corrected field alone when it runs again (same approach as RFP details and
 * the CRM import).
 */


const CORRECTABLE = ["document_type", "version_status", "required_for_response", "requirements_source"] as const;
export type CorrectableField = (typeof CORRECTABLE)[number];

export interface CorrectionInput {
  rfp_id: string;
  package_item_id: string;
  actor_id: string;
  document_type: string;
  version_status: string;
  required_for_response: boolean;
  /** Read for requirements or not. Unset leaves the file as it is (the app's choice stays the app's). */
  requirements_source?: boolean;
  /** The year of an earlier round. Unset leaves it; it is kept only for that kind. */
  round?: number | null;
  /**
   * Item 4 S1, "Let Signet decide": the file goes back to Signet. Its fields return to what the inventory last gave them,
   * Read for requirements returns to Signet's choice (null), and the inventory may type the file again (`corrections`).
   * The other fields of the input are ignored.
   */
  to_signet?: boolean;
}

export interface CorrectionResult {
  ok: boolean;
  message: string;
}

export function correctPackageItem(db: Db, given: CorrectionInput): CorrectionResult {
  if (!given.actor_id) return { ok: false, message: "Correcting a file needs a named person." };
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, given.package_item_id)).get();
  if (!item || item.rfp_id !== given.rfp_id) return { ok: false, message: "That file is gone. Reload and try again." };
  const input: CorrectionInput = given.to_signet ? { ...given, ...signetValues(db, given.rfp_id, item), round: null } : given;
  // The model's type is free text, so the value already on the file is always allowed to stay.
  if (!(DOCUMENT_TYPES as readonly string[]).includes(input.document_type) && input.document_type !== item.document_type) return { ok: false, message: "Choose a document type." };
  if (!(VERSION_STATUS as readonly string[]).includes(input.version_status)) return { ok: false, message: "Choose a version." };

  const next = {
    document_type: input.document_type,
    version_status: input.version_status as (typeof VERSION_STATUS)[number],
    required_for_response: input.required_for_response,
    requirements_source: input.to_signet ? null : (input.requirements_source ?? item.requirements_source),
  };
  const before = { document_type: item.document_type, version_status: item.version_status, required_for_response: item.required_for_response, requirements_source: item.requirements_source };
  const changed = CORRECTABLE.filter((k) => next[k] !== before[k]);
  const name = item.original_filename ?? item.normalized_display_name;
  // The year of an earlier round lives on the event, not on the file; any other kind has none.
  const roundBefore = roundOf(db, input.rfp_id, item.package_item_id);
  if (input.round != null && !validRound(input.round)) return { ok: false, message: "The year is four digits, like 2023." };
  const roundAfter = next.document_type === "earlier_round" ? (input.round === undefined ? roundBefore : input.round) : null;
  if (next.document_type === "earlier_round" && roundAfter === null) return { ok: false, message: "An earlier round needs its year, like 2023." };
  const roundChanged = roundAfter !== roundBefore;
  // Back to Signet with nothing to change still records, so the inventory may type the file again.
  const frozen = input.to_signet && (corrections(db, input.rfp_id).get(item.package_item_id)?.fields.size ?? 0) > 0;
  if (changed.length === 0 && !roundChanged && !frozen) return { ok: true, message: input.to_signet ? `Signet already decides ${name}.` : "Nothing changed." };

  const correlation_id = randomUUID();
  db.update(package_items).set(next).where(eq(package_items.package_item_id, item.package_item_id)).run();
  recordEvent(db, {
    correlation_id,
    rfp_id: input.rfp_id,
    event_type: "package_item.corrected",
    actor_type: "user",
    actor_id: input.actor_id,
    related_object_type: "package_item",
    related_object_id: item.package_item_id,
    metadata: {
      original_filename: name,
      changed,
      before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, next[k]])),
      ai_run_id: item.ai_run_id,
      ...(roundChanged ? { round: roundAfter, round_before: roundBefore } : {}),
      ...(input.to_signet ? { to_signet: true } : {}),
    },
  });
  // Set-asides follow the type: to terms, the rule runs on the file; away from terms, its contract text comes back.
  followTermsScope(db, { rfp_id: input.rfp_id, package_item_id: item.package_item_id, from: before.document_type, to: next.document_type, correlation_id });
  return { ok: true, message: input.to_signet ? `Signet decides ${name} again.` : `${name} corrected.` };
}

/**
 * What the inventory last gave a file, for "Let Signet decide": each field a live correction changed goes back to its value
 * before the first such correction; any other field is the inventory's already.
 */
function signetValues(db: Db, rfp_id: string, item: typeof package_items.$inferSelect): Pick<CorrectionInput, "document_type" | "version_status" | "required_for_response"> {
  const events = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.corrected"), eq(workflow_events.related_object_id, item.package_item_id)))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const first: Record<string, unknown> = {};
  for (const e of withoutReversed(events)) {
    // A file already handed back to Signet starts again from what it was given then.
    if (e.metadata.to_signet === true) {
      for (const k of Object.keys(first)) delete first[k];
      continue;
    }
    const before = (e.metadata.before ?? {}) as Record<string, unknown>;
    for (const f of (e.metadata.changed as string[] | undefined) ?? []) if (!(f in first) && f in before) first[f] = before[f];
  }
  const pick = <T,>(k: string, now: T): T => (k in first ? (first[k] as T) : now);
  return {
    document_type: pick("document_type", item.document_type),
    version_status: pick("version_status", item.version_status),
    required_for_response: pick("required_for_response", item.required_for_response),
  };
}

/** Per file, the fields a person corrected and who did it last. The inventory skips these fields. */
export function corrections(db: Db, rfp_id: string): Map<string, { fields: Set<CorrectableField>; by: string }> {
  const out = new Map<string, { fields: Set<CorrectableField>; by: string }>();
  const events = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.corrected")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  // A correction Undo this turn took back reads as never made, so the inventory may type that field again.
  for (const e of withoutReversed(events)) {
    if (!e.id) continue;
    const hit = out.get(e.id) ?? { fields: new Set<CorrectableField>(), by: e.actor_id };
    const after = (e.metadata.after ?? {}) as Record<string, unknown>;
    const before = (e.metadata.before ?? {}) as Record<string, unknown>;
    // A background file moved back to Part of this RFP: what the person left at unknown is the app's to type again.
    const back = before.version_status === "reference" && after.version_status !== "reference";
    // Item 4 S1: "Let Signet decide" hands every field back to the inventory.
    if (e.metadata.to_signet === true) {
      hit.fields.clear();
      hit.by = e.actor_id;
      out.set(e.id, hit);
      continue;
    }
    for (const f of (e.metadata.changed as string[] | undefined) ?? []) {
      if (!(CORRECTABLE as readonly string[]).includes(f)) continue;
      if (back && (f === "document_type" || f === "version_status") && after[f] === "unknown") hit.fields.delete(f as CorrectableField);
      else hit.fields.add(f as CorrectableField);
    }
    hit.by = e.actor_id;
    out.set(e.id, hit);
  }
  return out;
}

/** The year of an earlier round, from the latest correction that set it; null when none did. A correction Undo took back reads as never made. */
export function roundOf(db: Db, rfp_id: string, package_item_id: string): number | null {
  return rounds(db, rfp_id).get(package_item_id) ?? null;
}

/** Every file's year at once. */
export function rounds(db: Db, rfp_id: string): Map<string, number> {
  const events = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.corrected")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const out = new Map<string, number>();
  for (const e of withoutReversed(events)) {
    if (!e.id || !("round" in e.metadata)) continue;
    const r = e.metadata.round;
    if (validRound(r)) out.set(e.id, r);
    else out.delete(e.id);
  }
  return out;
}
