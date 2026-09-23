import crypto from "node:crypto";
import path from "node:path";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items, portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import { extractText } from "./extract-text";
import { addPackageItems } from "./store";
import { ADD_FILES_NOTE_MAX, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB } from "./upload-limits";

/**
 * Nikki's ingestion stage after the RFP exists: an addendum, a Q&A answer sheet or a
 * reissued form arrives, and a person adds it to the package. Intake conversion is the
 * other way in (intake.ts `convertToRfp`); both go through `addPackageItems`, which
 * chains a same-named file onto the one it replaces and never deletes either.
 *
 * Nothing here calls a model. Text is read locally so the next inventory and extraction
 * can see the file; the inventory itself is a separate act the person starts.
 * Lifecycle and completeness state are left alone: an attested package stays attested,
 * and the page says the new files came after that attestation.
 */

export interface AddFilesInput {
  files: Array<{ original_filename: string; buffer: Buffer }>;
  /** Why these arrived, in the person's words ("Addendum 2"). Kept on each captured event. */
  note?: string | null;
  added_by: string;
  source_type?: (typeof E.PACKAGE_SOURCE_TYPE)[number];
  correlation_id?: string;
}

export type AddedFileText = { status: "read"; chunk_count: number } | { status: "not_readable" } | { status: "failed"; message: string };

export interface AddedFile {
  package_item_id: string;
  original_filename: string;
  size_bytes: number;
  /** The earlier file of the same name this one replaces, if any. */
  supersedes: { package_item_id: string; identical_bytes: boolean; captured_at: string } | null;
  text: AddedFileText;
}

export interface AddFilesResult {
  rfp_id: string;
  note: string | null;
  added: AddedFile[];
  /** Set when a person had attested the package before these files arrived. */
  attested_before: { attested_by: string; attested_at: string } | null;
  lifecycle_state: string;
}

/** A refused request, worded for the person who made it. */
export class AddFilesError extends Error {}

/** Formats `extractText` can read. Anything else is stored and listed, with no text. */
const READABLE = /\.(pdf|docx?|xlsx?)$/i;

/** A browser sends a bare name, but a path in it must never reach the package store. */
export function safeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return base && base !== "." && base !== ".." ? base : "unnamed file";
}

export async function addFilesToRfp(db: Db, rfp_id: string, input: AddFilesInput): Promise<AddFilesResult> {
  const rfp = db
    .select({ lifecycle_state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();
  if (!rfp) throw new AddFilesError("That RFP doesn't exist.");

  const added_by = input.added_by.trim();
  if (!added_by) throw new AddFilesError("Name the person adding these files.");

  const files = input.files.filter((f) => f.buffer.length > 0);
  if (files.length === 0) throw new AddFilesError("Pick at least one file. Empty files are skipped.");
  const total = files.reduce((n, f) => n + f.buffer.length, 0);
  if (total > UPLOAD_LIMIT_BYTES) throw new AddFilesError(`These files come to more than ${UPLOAD_LIMIT_MB} MB. Add them in smaller batches.`);

  const note = input.note?.trim().slice(0, ADD_FILES_NOTE_MAX) || null;
  const correlation_id = input.correlation_id ?? `add-files-${rfp_id}-${crypto.randomUUID()}`;
  const checklist = db
    .select({ attested_by: portal_checklists.attested_by, attested_at: portal_checklists.attested_at })
    .from(portal_checklists)
    .where(eq(portal_checklists.rfp_id, rfp_id))
    .orderBy(desc(portal_checklists.attested_at))
    .get();

  const rows = await addPackageItems(
    db,
    rfp_id,
    files.map((f) => ({
      buffer: f.buffer,
      original_filename: safeFilename(f.original_filename),
      source_type: input.source_type ?? "manual_upload",
      captured_by: added_by,
    })),
    { correlation_id, actor_type: "user", metadata: { note, added_after_rfp_created: true } },
  );

  const previous = new Map(
    rows.some((r) => r.supersedes_package_item_id)
      ? db
          .select({ id: package_items.package_item_id, checksum: package_items.checksum, captured_at: package_items.downloaded_or_captured_at })
          .from(package_items)
          .where(inArray(package_items.package_item_id, rows.map((r) => r.supersedes_package_item_id).filter((x): x is string => !!x)))
          .all()
          .map((r) => [r.id, r] as const)
      : [],
  );

  const added: AddedFile[] = [];
  for (const row of rows) {
    const name = row.original_filename ?? row.normalized_display_name;
    let text: AddedFileText = { status: "not_readable" };
    if (READABLE.test(name)) {
      try {
        const r = await extractText(db, row.package_item_id, { correlation_id, actor_type: "system" });
        text = { status: "read", chunk_count: r.chunk_count };
      } catch (err) {
        text = { status: "failed", message: (err as Error).message };
      }
    }
    added.push({
      package_item_id: row.package_item_id,
      original_filename: name,
      size_bytes: row.size_bytes ?? 0,
      supersedes: row.supersedes_package_item_id
        ? {
            package_item_id: row.supersedes_package_item_id,
            identical_bytes: previous.get(row.supersedes_package_item_id)?.checksum === row.checksum,
            captured_at: previous.get(row.supersedes_package_item_id)?.captured_at ?? "",
          }
        : null,
      text,
    });
  }

  return {
    rfp_id,
    note,
    added,
    attested_before: checklist?.attested_by && checklist.attested_at ? { attested_by: checklist.attested_by, attested_at: checklist.attested_at } : null,
    lifecycle_state: rfp.lifecycle_state,
  };
}

// ------------------------------------------------------------------ view

export interface UninventoriedFile {
  package_item_id: string;
  original_filename: string;
  note: string | null;
  captured_at: string;
}

export interface PackageChanges {
  inventory_ran: boolean;
  /**
   * Files the inventory hasn't seen: captured after the last inventory, or, when none has run,
   * the ones added to the RFP after it was created (Add files).
   */
  since_inventory: UninventoriedFile[];
  /** Files captured after the latest attestation. Empty when nobody has attested. */
  since_attestation: UninventoriedFile[];
  /** package_item_id -> the file that replaced it. */
  superseded_by: Map<string, string>;
}

/**
 * What changed in the package since the last inventory and the last attestation, read from
 * the append-only event log (a `package_item.captured` event after the latest
 * `package.inventory_recorded` or `portal_checklist.attested`). Read-only.
 */
export function packageChanges(db: Db, rfp_id: string): PackageChanges {
  const last = (type: (typeof E.WORKFLOW_EVENT_TYPES)[number]) =>
    db
      .select({ sequence: workflow_events.sequence })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, type)))
      .orderBy(desc(workflow_events.sequence))
      .get()?.sequence ?? null;
  const inventoryAt = last("package.inventory_recorded");
  const attestedAt = last("portal_checklist.attested");

  const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const byId = new Map(items.map((i) => [i.package_item_id, i] as const));
  const superseded_by = new Map<string, string>();
  for (const i of items) if (i.supersedes_package_item_id) superseded_by.set(i.supersedes_package_item_id, i.package_item_id);

  const captured = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.captured")))
    .orderBy(asc(workflow_events.sequence))
    .all()
    .filter((e) => e.related_object_id && byId.has(e.related_object_id));

  const toFile = (e: (typeof captured)[number]): UninventoriedFile => {
    const item = byId.get(e.related_object_id!)!;
    const note = (e.metadata as { note?: unknown }).note;
    return {
      package_item_id: item.package_item_id,
      original_filename: item.original_filename ?? item.normalized_display_name,
      note: typeof note === "string" ? note : null,
      captured_at: e.event_at,
    };
  };

  // Before any inventory, only files added to an existing RFP count as news; the rest are the package.
  const since_inventory = (
    inventoryAt === null ? captured.filter((e) => (e.metadata as { added_after_rfp_created?: unknown }).added_after_rfp_created === true) : captured.filter((e) => e.sequence > inventoryAt)
  ).map(toFile);
  const since_attestation = attestedAt === null ? [] : captured.filter((e) => e.sequence > attestedAt).map(toFile);

  return { inventory_ran: inventoryAt !== null, since_inventory, since_attestation, superseded_by };
}
