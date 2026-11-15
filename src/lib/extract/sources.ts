import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, package_items, requirements, source_references, workflow_events } from "@/lib/domain/schema";
import { isSpreadsheet } from "./context";
import { REMOVED_STATUS } from "./outline";
import { replacedIds } from "@/lib/ingest/replaces";
import type { StepKind } from "@/lib/chain/steps";

/**
 * Which files requirements are read from.
 * A person can say per file (`package_items.requirements_source`); a file nobody chose for is read
 * when the inventory typed it a questionnaire or solicitation, or it's a spreadsheet. When no file
 * qualifies, the files nobody chose for are read, never one a person marked Not read. A Reference
 * file and an earlier copy a later file replaced are never read. Read-only.
 */

/** Types the app reads for requirements on its own. Everything else (pricing form, terms) is handled elsewhere. */
const DECOMPOSE_TYPES = ["questionnaire", "solicitation"];

type FileRow = Pick<
  typeof package_items.$inferSelect,
  "package_item_id" | "document_type" | "original_filename" | "normalized_display_name" | "version_status" | "requirements_source" | "supersedes_package_item_id"
>;

export interface RequirementFiles {
  /** Read first: chosen by a person, or typed as the RFP's questions. */
  chosen: string[];
  /** Read only when nothing chosen has text: the files nobody chose for. */
  fallback: string[];
  /** True when every current file is marked Not read, so nothing will be read. */
  none_marked: boolean;
}

/** Whether a file nobody chose for is read on its type. */
function readsByType(row: Pick<FileRow, "document_type" | "original_filename" | "normalized_display_name">): boolean {
  return DECOMPOSE_TYPES.includes(row.document_type) || isSpreadsheet(row.original_filename ?? row.normalized_display_name);
}

/** Which of an RFP's files requirements are read from. */
export function requirementFilesOf(rows: FileRow[]): RequirementFiles {
  const replaced = replacedIds(rows);
  const live = rows.filter((r) => !replaced.has(r.package_item_id) && r.version_status !== "reference");
  const chosen = live.filter((r) => r.requirements_source === true || (r.requirements_source === null && readsByType(r))).map((r) => r.package_item_id);
  const fallback = live.filter((r) => r.requirements_source === null).map((r) => r.package_item_id);
  return { chosen, fallback, none_marked: live.length > 0 && live.every((r) => r.requirements_source === false) };
}

export function requirementFiles(db: Db, rfp_id: string): RequirementFiles {
  return requirementFilesOf(db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all());
}

/** The ids a read will use: the chosen files, or the fallback when no chosen file exists. */
export function filesToRead(files: RequirementFiles): string[] {
  return files.chosen.length > 0 ? files.chosen : files.fallback;
}

export const NONE_MARKED = "No file is marked as the RFP itself. On Files, press the pencil on the RFP and choose The RFP itself.";

/**
 * Requirements still on the list that came only from a file now not read: each live row whose
 * citations all point at one such file. package_item_id -> count. A row a person added cites nothing
 * and is never counted.
 */
export function rowsFromUnreadFiles(db: Db, rfp_id: string): Map<string, number> {
  const rows = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const read = new Set(filesToRead(requirementFilesOf(rows)));
  const unread = new Set(rows.filter((r) => !read.has(r.package_item_id)).map((r) => r.package_item_id));
  const out = new Map<string, number>();
  if (unread.size === 0) return out;
  for (const { file } of rowsByFile(db, rfp_id)) if (file && unread.has(file)) out.set(file, (out.get(file) ?? 0) + 1);
  return out;
}

/** D-524: each live requirement whose citations all point at one file that is not read now, with that file. */
export function rowsOnlyFromUnreadFiles(db: Db, rfp_id: string): Array<{ id: string; file: string }> {
  const rows = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const read = new Set(filesToRead(requirementFilesOf(rows)));
  return rowsByFile(db, rfp_id).filter((r) => !read.has(r.file));
}

/** The ids of the live requirements that came only from this one file (Read this file replaces the untouched ones). */
export function rowsFromFile(db: Db, rfp_id: string, package_item_id: string): string[] {
  return rowsByFile(db, rfp_id).filter((r) => r.file === package_item_id).map((r) => r.id);
}

/** Each live requirement whose citations all point at one file: its id and that file. A row a person added cites nothing and is left out. */
function rowsByFile(db: Db, rfp_id: string): Array<{ id: string; file: string }> {
  const reqs = db
    .select({ id: requirements.requirement_id, refs: requirements.source_reference_ids, status: requirements.status })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.status !== REMOVED_STATUS && r.refs.length > 0);
  const refIds = [...new Set(reqs.flatMap((r) => r.refs))];
  if (refIds.length === 0) return [];
  const fileOf = new Map<string, string | null>();
  for (let i = 0; i < refIds.length; i += 500) {
    for (const ref of db
      .select({ id: source_references.source_reference_id, type: source_references.source_object_type, object: source_references.source_object_id })
      .from(source_references)
      .where(inArray(source_references.source_reference_id, refIds.slice(i, i + 500)))
      .all())
      fileOf.set(ref.id, ref.type === "package_item" ? ref.object : null);
  }
  const out: Array<{ id: string; file: string }> = [];
  for (const r of reqs) {
    const files = new Set(r.refs.map((id) => fileOf.get(id) ?? null));
    if (files.size !== 1) continue;
    const [file] = files;
    if (file) out.push({ id: r.id, file });
  }
  return out;
}

/** What "Read this file" does for one file, or why it can't: an addendum gets the addendum read, a file read for requirements gets the requirements read. */
export type FileRead = { kind: "addendum" | "requirements"; refusal?: undefined } | { kind?: undefined; refusal: string };

export function fileReadOf(db: Db, rfp_id: string, package_item_id: string, loaded?: Array<typeof package_items.$inferSelect>): FileRead {
  // A page asking about every file passes the rows once.
  const rows = loaded ?? db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const item = rows.find((r) => r.package_item_id === package_item_id);
  if (!item) return { refusal: "No such file on this RFP." };
  if (rows.some((r) => r.supersedes_package_item_id === package_item_id)) return { refusal: "A later file replaces this one, so it is not read." };
  if (item.version_status === "reference") return { refusal: "A reference file is not read for anything." };
  if (!item.text_extracted_at) return { refusal: "This file has no text yet. Read the files first." };
  if (item.document_type === "addendum") return { kind: "addendum" };
  if (requirementFilesOf(rows).chosen.includes(package_item_id)) return { kind: "requirements" };
  return { refusal: "This file is not read for requirements. Mark it Read first (the pencil on its row)." };
}

/**
 * When requirements were last read for this RFP (a first read or Read the RFP again that finished), or null.
 * A list with no finished read on record (made before reads were jobs, or loaded) dates from its first row.
 */
function lastRead(db: Db, rfp_id: string): string | null {
  const job = db
    .select({ at: jobs.finished_at })
    .from(jobs)
    .where(and(eq(jobs.rfp_id, rfp_id), inArray(jobs.kind, ["extraction", "reread"] satisfies StepKind[]), eq(jobs.status, "succeeded")))
    .orderBy(desc(jobs.finished_at))
    .get();
  if (job?.at) return job.at;
  const first = db.select({ at: requirements.created_at }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.created_at)).get();
  return first?.at ?? null;
}

/**
 * Files a person marked Read after requirements were last read, so nothing has been read from them
 * yet. Empty before the first read, which reads them anyway.
 */
export function markedSinceLastRead(db: Db, rfp_id: string): string[] {
  const since = lastRead(db, rfp_id);
  if (!since) return [];
  const marks = db
    .select({ id: workflow_events.related_object_id, type: workflow_events.event_type, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["package_item.captured", "package_item.corrected"])))
    .all()
    .filter((e) => e.id && e.at > since)
    .filter((e) =>
      e.type === "package_item.captured" ? (e.metadata as { requirements_source?: unknown }).requirements_source === true : ((e.metadata.changed as string[] | undefined) ?? []).includes("requirements_source"),
    );
  if (marks.length === 0) return [];
  const read = new Set(requirementFiles(db, rfp_id).chosen);
  const items = new Map(db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all().map((r) => [r.package_item_id, r] as const));
  return [...new Set(marks.map((e) => e.id!))].filter((id) => read.has(id) && items.get(id)?.requirements_source === true);
}
