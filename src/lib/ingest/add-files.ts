import crypto from "node:crypto";
import { onPackage } from "@/lib/domain/package-files";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfpRefusal } from "@/lib/actions/rfp-gate";
import { package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import { extractText } from "./extract-text";
import { safeFilename } from "./filename";
import { addPackageItems } from "./store";
import { CANNOT_REPLACE_RFP, mayReplace, setReplaces } from "./replaces";
import { correctPackageItem } from "./corrections";
import { isBackground, KEEP_UNREAD, validRound, type BackgroundKind } from "./file-roles";
import { lastTriageEvent } from "./stage-checks";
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
  /** `requirements_source`: the person's tick, Read for requirements or not; unset lets the app decide. */
  files: Array<{ original_filename: string; buffer: Buffer; requirements_source?: boolean | null; /** Background, not part of the RFP: its kind and, for an earlier round, the year. It is never read for requirements. */ background?: { kind: BackgroundKind; round?: number | null }; /** D-384: the type a person chose ("Addendum or answers to questions", "Contract or terms to review"); kept by the inventory. */ document_type?: "addendum" | "terms" | null; /** D-524: the earlier file this one replaces when its name differs ("v2" to "v3"); the name match covers a same-named copy. */ replaces?: string | null }>;
  /** Why these arrived, in the person's words ("Addendum 2"). Kept on each captured event. */
  note?: string | null;
  added_by: string;
  source_type?: (typeof E.PACKAGE_SOURCE_TYPE)[number];
  correlation_id?: string;
}

export type AddedFileText = { status: "read"; chunk_count: number } | { status: "no_text" } | { status: "not_readable" } | { status: "kept" } | { status: "failed"; message: string };

export interface AddedFile {
  package_item_id: string;
  original_filename: string;
  size_bytes: number;
  /** The earlier file of the same name this one replaces, if any. */
  supersedes: { package_item_id: string; identical_bytes: boolean; captured_at: string; original_filename: string | null } | null;
  text: AddedFileText;
  /** Read for requirements (true), not (false), or the app decides by type (null). */
  requirements_source: boolean | null;
  /** The kind it was added as when it is background, not part of the RFP. */
  background: BackgroundKind | null;
}

export interface AddFilesResult {
  rfp_id: string;
  note: string | null;
  added: AddedFile[];
  /** Set when a person had attested the package before these files arrived. */
  attested_before: { attested_by: string; attested_at: string } | null;
  lifecycle_state: string;
  /** The RFP had requirements before these arrived, so a file marked Read waits for Read the RFP again. */
  had_requirements: boolean;
  /** The act's correlation id: Undo of adding these files names it (remove-files.ts). */
  batch: string;
}

/** A refused request, worded for the person who made it. */
export class AddFilesError extends Error {}

/** What Files and checks says once files are added: how many, how many replace an earlier copy, and whether the inventory restarted to type them. */
export function addedLine(added: ReadonlyArray<Pick<AddedFile, "supersedes">>, typing: boolean): string {
  const replaced = added.filter((a) => a.supersedes).length;
  const n = added.length;
  const them = n === 1 ? "it is" : "they are";
  return `Added ${n} ${n === 1 ? "file" : "files"}${replaced ? `, ${replaced} replacing an earlier copy` : ""}.${typing ? ` The inventory is running again so ${them} typed.` : ` Read the files so ${them} typed.`}`;
}

/** Formats `extractText` can read. Anything else is stored and listed, with no text. */
export const READABLE = /\.(pdf|docx?|xlsx?|txt)$/i;

export { safeFilename };

export async function addFilesToRfp(db: Db, rfp_id: string, input: AddFilesInput): Promise<AddFilesResult> {
  const added_by = input.added_by.trim();
  if (!added_by) throw new AddFilesError("Name the person adding these files.");
  // D-612: files join only an RFP this person may change, never someone else's practice RFP. A won or lost bid still
  // takes files (D-545 runs through debrief: an award letter, debrief notes); the chain starts no paid read on it (`readyToStart`).
  const refused = rfpRefusal(db, rfp_id, added_by, { closedOk: true });
  if (refused) throw new AddFilesError(refused.message);
  const rfp = db.select({ lifecycle_state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;

  const files = input.files.filter((f) => f.buffer.length > 0);
  // D-524: an earlier file a person names must be one this file may replace, checked before anything is stored.
  for (const f of files) {
    if (!f.replaces) continue;
    const old = db.select().from(package_items).where(and(eq(package_items.package_item_id, f.replaces), onPackage(rfp_id))).get();
    if (!old) throw new AddFilesError("The file it replaces is not in this RFP's files.");
    if (db.select({ id: package_items.package_item_id }).from(package_items).where(and(onPackage(rfp_id), eq(package_items.supersedes_package_item_id, f.replaces))).get()) throw new AddFilesError(`“${old.original_filename ?? old.normalized_display_name}” is already replaced by a later file. Choose the newest copy.`);
    if (!mayReplace(!!f.background, isBackground(old))) throw new AddFilesError(CANNOT_REPLACE_RFP);
    if (files.filter((g) => g.replaces === f.replaces).length > 1) throw new AddFilesError("Two new files cannot replace the same earlier file.");
  }
  if (files.length === 0) throw new AddFilesError("Choose at least one file. Empty files are skipped.");
  const total = files.reduce((n, f) => n + f.buffer.length, 0);
  if (total > UPLOAD_LIMIT_BYTES) throw new AddFilesError(`These files come to more than ${UPLOAD_LIMIT_MB} MB. Add them in smaller batches.`);

  for (const f of files) if (f.background?.kind === "earlier_round" && !validRound(f.background.round)) throw new AddFilesError("An earlier round needs its year, like 2023.");

  const note = input.note?.trim().slice(0, ADD_FILES_NOTE_MAX) || null;
  const correlation_id = input.correlation_id ?? `add-files-${rfp_id}-${crypto.randomUUID()}`;
  const had_requirements = !!db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get();
  const triage = lastTriageEvent(db, rfp_id);
  const checklist = triage ? { attested_by: triage.actor_id, attested_at: triage.event_at } : undefined;

  const rows = await addPackageItems(
    db,
    rfp_id,
    files.map((f) => ({
      buffer: f.buffer,
      original_filename: safeFilename(f.original_filename),
      source_type: input.source_type ?? "manual_upload",
      captured_by: added_by,
      requirements_source: f.background ? undefined : f.requirements_source,
      background: !!f.background,
    })),
    { correlation_id, actor_type: "user", metadata: { note, added_after_rfp_created: true } },
  );

  // D-524: a person's choice of the earlier file, set as they chose (over a same-name match), through the one function.
  for (const [n, row] of rows.entries()) {
    const replaces = files[n]?.replaces;
    if (!replaces || row.supersedes_package_item_id === replaces) continue;
    const set = setReplaces(db, { rfp_id, package_item_id: row.package_item_id, replaces, background: !!files[n]?.background, by: { actor_type: "user", actor_id: added_by, correlation_id } });
    if (!set.ok) throw new AddFilesError(set.message);
    row.supersedes_package_item_id = replaces;
  }

  const previous = new Map(
    rows.some((r) => r.supersedes_package_item_id)
      ? db
          .select({ id: package_items.package_item_id, checksum: package_items.checksum, captured_at: package_items.downloaded_or_captured_at, name: package_items.original_filename })
          .from(package_items)
          .where(inArray(package_items.package_item_id, rows.map((r) => r.supersedes_package_item_id).filter((x): x is string => !!x)))
          .all()
          .map((r) => [r.id, r] as const)
      : [],
  );

  // A background file is recorded as corrected (kind, and the year) so Activity and the row say who set it; the inventory leaves it out.
  // D-384: so is a type the person chose (addendum, terms), so typing the files again keeps it.
  for (const [n, row] of rows.entries()) {
    const bg = files[n]?.background;
    const type = files[n]?.document_type;
    if (bg) correctPackageItem(db, { rfp_id, package_item_id: row.package_item_id, actor_id: added_by, document_type: bg.kind, version_status: "reference", required_for_response: false, round: bg.kind === "earlier_round" ? bg.round : undefined });
    else if (type) {
      const now = db.select({ version_status: package_items.version_status, required: package_items.required_for_response }).from(package_items).where(eq(package_items.package_item_id, row.package_item_id)).get();
      if (now) correctPackageItem(db, { rfp_id, package_item_id: row.package_item_id, actor_id: added_by, document_type: type, version_status: type === "addendum" ? "addendum" : now.version_status, required_for_response: now.required });
    }
  }

  const added: AddedFile[] = [];
  for (const row of rows) {
    const name = row.original_filename ?? row.normalized_display_name;
    let text: AddedFileText = { status: "not_readable" };
    // D-283: a file kept without reading is stored and listed, and its text is never taken out.
    if (files[rows.indexOf(row)]?.background?.kind === KEEP_UNREAD) text = { status: "kept" };
    else if (READABLE.test(name)) {
      try {
        const r = await extractText(db, row.package_item_id, { correlation_id, actor_type: "system" });
        // A scanned PDF reads without error but yields nothing to extract from.
        text = r.chunk_count > 0 ? { status: "read", chunk_count: r.chunk_count } : { status: "no_text" };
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
            original_filename: previous.get(row.supersedes_package_item_id)?.name ?? null,
          }
        : null,
      text,
      requirements_source: row.requirements_source,
      background: files[rows.indexOf(row)]?.background?.kind ?? null,
    });
  }

  return {
    rfp_id,
    note,
    added,
    attested_before: checklist?.attested_by && checklist.attested_at ? { attested_by: checklist.attested_by, attested_at: checklist.attested_at } : null,
    lifecycle_state: rfp.lifecycle_state,
    had_requirements,
    batch: correlation_id,
  };
}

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
  // D-151: files after the Triage attestation, not after a later stage's check.
  const attestedAt = lastTriageEvent(db, rfp_id)?.sequence ?? null;

  const items = db.select().from(package_items).where(onPackage(rfp_id)).all();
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
  )
    .filter((e) => !isBackground(byId.get(e.related_object_id!)!)) // a background file is never typed
    .map(toFile);
  const since_attestation = attestedAt === null ? [] : captured.filter((e) => e.sequence > attestedAt && !isBackground(byId.get(e.related_object_id!)!)).map(toFile);

  return { inventory_ran: inventoryAt !== null, since_inventory, since_attestation, superseded_by };
}
