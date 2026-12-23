import { randomUUID } from "node:crypto";
import { typeByRule } from "@/lib/domain/actor-kind";
import { and, asc, desc, eq, inArray, getTableColumns } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_passages, requirement_reads, workflow_events } from "@/lib/domain/schema";
import { withoutReversed } from "@/lib/actions/reverse";
import { fileOfRows, type RowsRead } from "./list-confirm";
import { inDocumentOrder, isHeading } from "./outline";

/**
 * Parsing step 4. A row whose words came from a scanned page can carry a misread
 * number the model can't tell from a real one, so a person checks the words against the page before the
 * file's list can be confirmed (`list_text_open`) and before the question is drafted. The check is a person's:
 *
 * - `requirement.text_confirmed {requirement_id, requirement_read_id, passage_ids}`, an append-only event; or
 * - the person's own correction of the words (`requirement.edited` with the words in `changed`).
 *
 * Neither counts when it came through Ask, a routine or an agent (AI never confirms), or when it was undone. A check is
 * of the words behind the row, so it holds for the row as long as the same passages are behind it: reading
 * the file again gives a row over the same passages the same standing.
 */

export const TEXT_CONFIRMED = "requirement.text_confirmed";

const key = (ids: readonly string[]) => [...ids].sort().join("|");

/** An act a person pressed: not one Ask, a routine, a task or an agent's tool made on their behalf. */
const byPerson = (e: { actor_type: string; metadata: unknown }) => {
  const via = (e.metadata as { via?: string } | null)?.via;
  return e.actor_type === "user" && (via === undefined || via === "button");
};

/** The live rows read from a scanned page whose words no person has checked yet, each with its file. */
export function textOpenRows(db: Db, rfp_id: string, read?: RowsRead, scannedRow?: (requirement_id: string) => boolean): Map<string, string | null> {
  const rows = (read?.rows ?? inDocumentOrder(db, rfp_id)).filter((r) => !isHeading(r) && r.passage_ids?.length);
  const out = new Map<string, string | null>();
  if (!rows.length) return out;
  const open = scannedRow ? rows.filter((r) => scannedRow(r.requirement_id)) : scannedRows(db, rows);
  if (!open.length) return out;

  const events = withoutReversed(
    db
      .select({ ...getTableColumns(workflow_events), actor_type: typeByRule() })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, [TEXT_CONFIRMED, "requirement.edited"])))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  ).filter(byPerson);
  const checked = new Set<string>();
  const edited = new Set<string>();
  for (const e of events) {
    const m = e.metadata as { passage_ids?: string[]; changed?: string[]; split_into?: string } | null;
    if (e.event_type === TEXT_CONFIRMED && m?.passage_ids) checked.add(key(m.passage_ids));
    // A split (D-262) cuts the scan's words without checking them, so both its rows stay open, as the new one does.
    if (e.event_type === "requirement.edited" && e.related_object_id && m?.changed?.includes("requirement_text") && !m.split_into) edited.add(e.related_object_id);
  }
  const files = read?.fileOf ?? fileOfRows(db, rfp_id, rows);
  for (const r of open) if (!edited.has(r.requirement_id) && !checked.has(key(r.passage_ids!))) out.set(r.requirement_id, files.get(r.requirement_id) ?? null);
  return out;
}

/** The rows with a passage read off a scan. */
function scannedRows<R extends { passage_ids: string[] | null }>(db: Db, rows: readonly R[]): R[] {
  const scanned = new Set<string>();
  const ids = [...new Set(rows.flatMap((r) => r.passage_ids!))];
  for (let k = 0; k < ids.length; k += 500) {
    for (const p of db.select({ id: document_passages.passage_id, style: document_passages.style }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(k, k + 500))).all()) if (p.style.ocr) scanned.add(p.id);
  }
  return rows.filter((r) => r.passage_ids!.some((id) => scanned.has(id)));
}

export function textOpenByFile(db: Db, rfp_id: string, read?: RowsRead): Map<string, number> {
  const n = new Map<string, number>();
  for (const file of textOpenRows(db, rfp_id, read).values()) if (file) n.set(file, (n.get(file) ?? 0) + 1);
  return n;
}

export type WordsResult = { ok: true; message: string; confirmed: number } | { ok: false; message: string };

/**
 * A person's check of some rows' words against the scan, one event each in the RFP's activity. Rows that
 * aren't from a scanned page, or are already checked, are left alone. The library half of the act the
 * Requirements screen presses (the act itself comes with that screen).
 */
export function confirmWords(db: Db, input: { rfp_id: string; requirement_ids: string[]; actor_id: string }): WordsResult {
  if (!input.actor_id) return { ok: false, message: "Checking the words needs a named person." };
  const open = textOpenRows(db, input.rfp_id);
  const rows = new Map(inDocumentOrder(db, input.rfp_id).map((r) => [r.requirement_id, r] as const));
  const todo = [...new Set(input.requirement_ids)].filter((id) => open.has(id) && rows.get(id)?.passage_ids?.length);
  if (!todo.length) return { ok: false, message: "Nothing to check there: those words are already checked, or were not read from a scan." };
  const reads = new Map<string, string>();
  for (const r of db.select().from(requirement_reads).where(eq(requirement_reads.rfp_id, input.rfp_id)).orderBy(desc(requirement_reads.read_at)).all()) if (!reads.has(r.package_item_id)) reads.set(r.package_item_id, r.requirement_read_id);
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    for (const id of todo) {
      const row = rows.get(id)!;
      const file = open.get(id);
      recordEvent(tx, {
        rfp_id: input.rfp_id,
        event_type: TEXT_CONFIRMED,
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id,
        related_object_type: "requirement",
        related_object_id: id,
        metadata: { requirement_id: id, requirement_read_id: (file && reads.get(file)) ?? null, passage_ids: [...row.passage_ids!].sort() },
      });
    }
  });
  return { ok: true, confirmed: todo.length, message: `Checked the words of ${todo.length} ${todo.length === 1 ? "row" : "rows"} against the scan, under your name.` };
}
