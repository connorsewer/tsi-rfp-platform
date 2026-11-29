import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { appendEvent } from "@/lib/actions/events";
import { alreadyReversed, reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { txDb } from "@/lib/domain/tx";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { deliverables, document_passages, package_items, workflow_events } from "@/lib/domain/schema";
import { cleanFormat, FORMAT_FONTS, MAX_SIZE_PT, MIN_SIZE_PT, TEMPLATE_FORMAT, type DocumentFormat } from "@/lib/export/format/format";

/**
 * D-575. The RFP's document format: the one source every response document takes its format from,
 * unless that document sets its own (`documentFormat`). Each change is a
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
  /** The RFP passages Signet read it from; empty when a person set it. */
  said_in: string[];
  /** Signet read a rule the RFP leaves open (a choice, "or similar", two passages that disagree), so a person should check it. */
  unsure: boolean;
};

const formatEvents = (db: Db, rfp_id: string): WorkflowEventRow[] =>
  db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, FORMAT_EVENT)))
    .orderBy(asc(workflow_events.sequence))
    .all() as WorkflowEventRow[];

type FormatMeta = { format?: unknown; by?: unknown; said_in?: unknown; unsure?: unknown; cleared?: unknown; reverses?: unknown };

/** The RFP's format as it stands. */
export function rfpFormat(db: Db, rfp_id: string): RfpFormat {
  const standing = withoutReversed(formatEvents(db, rfp_id)).at(-1);
  if (!standing) return { format: TEMPLATE_FORMAT, by: null, at: null, said_in: [], unsure: false };
  const m = (standing.metadata ?? {}) as FormatMeta;
  // Signet took back a rule whose file was replaced: the format reads as never set (PR D).
  if (m.by === "signet" && m.cleared === true) return { format: TEMPLATE_FORMAT, by: null, at: standing.event_at, said_in: [], unsure: false };
  const by = m.by === "signet" ? "signet" : "person";
  const said_in = by === "signet" && Array.isArray(m.said_in) ? m.said_in.filter((x): x is string => typeof x === "string") : [];
  return { format: cleanFormat(m.format), by, at: standing.event_at, said_in, unsure: by === "signet" && m.unsure === true };
}

/**
 * Whether a person took back a format Signet set. Undo cancels Signet's change, so nothing stands
 * and the format reads as never set; this is how Read again still knows a person said no to it.
 */
function signetTakenBack(events: readonly WorkflowEventRow[]): boolean {
  const signet = new Set(events.filter((e) => (e.metadata as FormatMeta | null)?.by === "signet").map((e) => e.event_id));
  return events.some((e) => {
    const id = (e.metadata as FormatMeta | null)?.reverses;
    return typeof id === "string" && signet.has(id);
  });
}

/**
 * Sets the RFP's format. A change to the same format writes nothing. Signet never writes over a
 * person's choice, and never sets it again once a person took back a format it set.
 */
export function setRfpFormat(
  db: Db,
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  input: { rfp_id: string; format: DocumentFormat; by: FormatSetBy; said_in?: string[]; unsure?: boolean },
): { ok: boolean; changed: boolean; message: string } {
  const now = rfpFormat(db, input.rfp_id);
  if (input.by === "signet" && now.by === "person") return { ok: true, changed: false, message: "A person set this RFP's format, so it stays." };
  if (input.by === "signet" && signetTakenBack(formatEvents(db, input.rfp_id))) return { ok: true, changed: false, message: "A person took back the format Signet set, so Signet leaves it." };
  const format = cleanFormat(input.format);
  if (JSON.stringify(format) === JSON.stringify(now.format) && now.by === input.by) return { ok: true, changed: false, message: "The format is already set that way." };
  appendEvent(db, principal, {
    rfp_id: input.rfp_id,
    event_type: FORMAT_EVENT,
    related_object_type: "rfp",
    related_object_id: input.rfp_id,
    metadata: {
      format,
      before: now.format,
      by: input.by,
      ...(input.by === "signet" && input.said_in?.length ? { said_in: input.said_in } : {}),
      ...(input.by === "signet" && input.unsure ? { unsure: true } : {}),
    },
  });
  return { ok: true, changed: true, message: "Saved the document format." };
}

/**
 * D-575 PR D. Why Signet's format is stale, or null: "superseded" when every passage it read the rule
 * from is still on record and every one is in a file since replaced. Keyed on the file's version, never
 * on a missing passage: a passage row that is gone (a file read again) says nothing, so it is not stale.
 * Null while a person's format stands, nobody set one, or Signet named no passage.
 */
export function formatStale(db: Db, rfp_id: string): "superseded" | null {
  const now = rfpFormat(db, rfp_id);
  if (now.by !== "signet" || now.said_in.length === 0) return null;
  const rows = db
    .select({ id: document_passages.passage_id, version: package_items.version_status })
    .from(document_passages)
    .innerJoin(package_items, eq(package_items.package_item_id, document_passages.package_item_id))
    .where(and(eq(document_passages.rfp_id, rfp_id), inArray(document_passages.passage_id, now.said_in)))
    .all();
  const found = new Set(rows.map((r) => r.id));
  return now.said_in.every((id) => found.has(id)) && rows.every((r) => r.version === "superseded") ? "superseded" : null;
}

/**
 * D-575 PR D. Signet takes back its own format when the file it read the rule from was replaced and
 * the new files state none: one event, so the template stands again and Undo puts the rule back.
 * Never over a person's format, and never after a person undid a format Signet wrote.
 */
export function clearSignetFormat(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, rfp_id: string): boolean {
  const now = rfpFormat(db, rfp_id);
  // After a person's Undo of any format Signet wrote (a take-back included), Signet leaves it, so it never flaps.
  if (now.by !== "signet" || signetTakenBack(formatEvents(db, rfp_id))) return false;
  appendEvent(db, principal, {
    rfp_id,
    event_type: FORMAT_EVENT,
    reason: "The file Signet read the format from was replaced, and the new files state no format.",
    related_object_type: "rfp",
    related_object_id: rfp_id,
    metadata: { format: TEMPLATE_FORMAT, before: now.format, by: "signet", cleared: true },
  });
  return true;
}

/**
 * Undo of a format change: it runs while that change is still the format, and appends a reverse
 * that cancels it, so the change before it stands again (Signet's, with its passages, when a
 * person's change is undone). A change made since stays.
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

/**
 * The line Draft › Proposal shows while Signet's format stands: the passages it read, whole, with
 * the file and place of each, in the order it named them; null when a person set it, or nobody has.
 */
export function formatFromRfp(db: Db, rfp_id: string): { passages: { passage_id: string; text: string; where: string }[]; unsure: boolean } | null {
  const now = rfpFormat(db, rfp_id);
  if (now.by !== "signet") return null;
  const rows = now.said_in.length
    ? db
        .select({ passage_id: document_passages.passage_id, text: document_passages.text, locator: document_passages.locator, file: package_items.normalized_display_name })
        .from(document_passages)
        .innerJoin(package_items, eq(package_items.package_item_id, document_passages.package_item_id))
        .where(and(eq(document_passages.rfp_id, rfp_id), inArray(document_passages.passage_id, now.said_in)))
        .all()
    : [];
  const by = new Map(rows.map((r) => [r.passage_id, r]));
  const passages = now.said_in.flatMap((id) => {
    const r = by.get(id);
    return r ? [{ passage_id: id, text: r.text, where: [r.file, r.locator].filter(Boolean).join(", ") }] : [];
  });
  return { passages, unsure: now.unsure };
}

/** The reason a format change taken back on the page carries, which Activity shows beside it. */
export const FORMAT_UNDONE = "Undo on Draft put the document format back.";

/** A format change taken back from its toast on the page, by the reverser Undo this turn uses. */
export function undoFormatSet(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, FORMAT_EVENT), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .get() as WorkflowEventRow | undefined;
  if (!e) return { ok: false, message: "There is no format change to undo." };
  if (alreadyReversed(db, input.rfp_id, e.event_id)) return { ok: false, message: "That change is already undone." };
  const done = db.transaction((tx) => reverseFormatSet(txDb(tx), e, { principal, undoes_turn: input.batch, reason: FORMAT_UNDONE }));
  return done.ok ? { ok: true, message: "The document format is back as it was." } : { ok: false, message: done.why };
}

export const FORMAT_REVERSERS = {
  [FORMAT_EVENT]: reverseFormatSet,
} satisfies Record<string, Reverser>;

/** Where a document's format comes from: its own, or the RFP's. */
export type FormatFrom = "document" | "rfp";

/**
 * The format a response document prints in: its own when it sets one, otherwise the RFP's. With no
 * document named, the narrative: the first narrative Word file in the stored outline, which is the
 * one the proposal export prints. A document that is gone, or an outline not stored yet, takes the RFP's.
 */
export function documentFormat(db: Db, rfp_id: string, deliverable_id?: string): { format: DocumentFormat; from: FormatFrom } {
  const own = db
    .select({ format: deliverables.format })
    .from(deliverables)
    .where(and(eq(deliverables.rfp_id, rfp_id), isNull(deliverables.removed_at), deliverable_id ? eq(deliverables.deliverable_id, deliverable_id) : eq(deliverables.kind, "narrative_word")))
    .orderBy(asc(deliverables.position), asc(deliverables.created_at))
    .limit(1)
    .get()?.format;
  return own ? { format: cleanFormat(own), from: "document" } : { format: rfpFormat(db, rfp_id).format, from: "rfp" };
}

/** A format rule as the RFP reader states it (`FormatRule`, src/lib/extract/outline-read.ts). */
export interface StatedRule {
  font: string | null;
  min_size_pt: number | null;
  line_spacing: number | null;
  margins_in: number | null;
  all_text?: boolean;
}

/**
 * D-575 PR C. The format a stated rule asks for, on top of the template's: a font Word ships (any case),
 * a smallest size, line spacing and margins, each kept only when a format can take it. What it cannot
 * take is named in `dropped` and left as the template has it; the format may then be the template's.
 */
export function formatFromRule(rule: StatedRule): { format: DocumentFormat; dropped: string[] } {
  const dropped: string[] = [];
  const font = rule.font ? (FORMAT_FONTS.find((f) => f.toLowerCase() === rule.font!.trim().toLowerCase()) ?? null) : null;
  if (rule.font && !font) dropped.push(`font ${rule.font.trim()}`);
  const size = rule.min_size_pt;
  const size_pt = size !== null && size >= MIN_SIZE_PT && size <= MAX_SIZE_PT ? Math.round(size * 2) / 2 : null;
  if (size !== null && size_pt === null) dropped.push(`size ${size} pt`);
  const ls = rule.line_spacing;
  const line_spacing = ls !== null && ls >= 1 && ls <= 3 ? Math.round(ls * 20) / 20 : null;
  if (ls !== null && line_spacing === null) dropped.push(`line spacing ${ls}`);
  const m = rule.margins_in;
  const margin = m !== null && m >= 0.25 && m <= 2.5 ? Math.round(m * 100) / 100 : null;
  if (m !== null && margin === null) dropped.push(`margins ${m} in`);
  const format = cleanFormat({ ...TEMPLATE_FORMAT, font, size_pt, size_scope: rule.all_text && size_pt !== null ? "all_text" : "body_text", line_spacing, margins_in: margin === null ? null : { top: margin, right: margin, bottom: margin, left: margin } });
  return { format, dropped };
}
