import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { jobs, package_items, requirement_reads, requirements, source_references, workflow_events } from "@/lib/domain/schema";
import { isSpreadsheet } from "./context";
import { REMOVED_STATUS } from "./outline";
import { replacedIds } from "@/lib/ingest/replaces";
import type { StepKind } from "@/lib/chain/steps";
import { listsRequirements, signetAnswer } from "@/lib/ingest/file-answer";

/**
 * Which files requirements are read from.
 * A person can say per file (`package_items.requirements_source`). A file nobody chose for is Signet's to decide: after the
 * inventory types it, `signetAnswer` (ingest/file-answer.ts, the same function the Files pencil shows) says whether it is read.
 * Nothing may be missed, so only an addendum and a price or submission form that is not a workbook are left out. A file nobody
 * chose for that a read already used stays read, so a bid in flight never loses rows to this rule (item 4 S1). With this rule
 * the fallback (the files nobody chose for, read when nothing chosen has text) rarely fires; it stays for a package whose
 * chosen files have no text. A Reference file and an earlier copy a later file replaced are never read. Read-only.
 */

/** Types the rule before item 4 S1 read on its own, kept for an RFP read before requirement_reads were recorded. */
const DECOMPOSE_TYPES = ["questionnaire", "solicitation"];

type FileRow = Pick<
  typeof package_items.$inferSelect,
  "package_item_id" | "document_type" | "original_filename" | "normalized_display_name" | "version_status" | "requirements_source" | "supersedes_package_item_id"
>;

export interface RequirementFiles {
  /** Read first: chosen by a person, or Signet's answer from the type. */
  chosen: string[];
  /** Read only when nothing chosen has text: the files nobody chose for. */
  fallback: string[];
  /** True when every current file is marked Not read, so nothing will be read. */
  none_marked: boolean;
}

/**
 * What reads already used, for files nobody chose for: the ids a requirements read recorded (`requirement_reads`), or
 * "legacy" for an RFP with rows but no recorded read, which keeps the rule it was read under.
 */
export type ReadBefore = ReadonlySet<string> | "legacy";
const NONE_READ: ReadBefore = new Set<string>();

/** Whether a file nobody chose for is read: Signet's answer from its type, or a read already used it. */
function readsByType(row: FileRow, before: ReadBefore): boolean {
  const name = row.original_filename ?? row.normalized_display_name ?? "";
  if (before === "legacy") return DECOMPOSE_TYPES.includes(row.document_type) || isSpreadsheet(name);
  return before.has(row.package_item_id) || listsRequirements(signetAnswer(row.document_type, name));
}

/** Which of an RFP's files requirements are read from. `before`: what reads already used (`readBefore`). */
export function requirementFilesOf(rows: FileRow[], before: ReadBefore = NONE_READ): RequirementFiles {
  const replaced = replacedIds(rows);
  const live = rows.filter((r) => !replaced.has(r.package_item_id) && r.version_status !== "reference");
  const chosen = live.filter((r) => r.requirements_source === true || (r.requirements_source === null && readsByType(r, before))).map((r) => r.package_item_id);
  const fallback = live.filter((r) => r.requirements_source === null).map((r) => r.package_item_id);
  return { chosen, fallback, none_marked: live.length > 0 && live.every((r) => r.requirements_source === false) };
}

/** The files a requirements read already used on this RFP, for `requirementFilesOf`. One indexed read. */
export function readBefore(db: Db, rfp_id: string): ReadBefore {
  const ids = new Set(db.selectDistinct({ id: requirement_reads.package_item_id }).from(requirement_reads).where(eq(requirement_reads.rfp_id, rfp_id)).all().map((r) => r.id));
  if (ids.size > 0) return ids;
  return db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).limit(1).get() ? "legacy" : ids;
}

export function requirementFiles(db: Db, rfp_id: string): RequirementFiles {
  return requirementFilesOf(db.select().from(package_items).where(onPackage(rfp_id)).all(), readBefore(db, rfp_id));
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
  const rows = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const read = new Set(filesToRead(requirementFilesOf(rows, readBefore(db, rfp_id))));
  const unread = new Set(rows.filter((r) => !read.has(r.package_item_id)).map((r) => r.package_item_id));
  const out = new Map<string, number>();
  if (unread.size === 0) return out;
  for (const { file } of rowsByFile(db, rfp_id)) if (file && unread.has(file)) out.set(file, (out.get(file) ?? 0) + 1);
  return out;
}

/** D-524: each live requirement whose citations all point at one file that is not read now, with that file. */
export function rowsOnlyFromUnreadFiles(db: Db, rfp_id: string): Array<{ id: string; file: string }> {
  const rows = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const read = new Set(filesToRead(requirementFilesOf(rows, readBefore(db, rfp_id))));
  return rowsByFile(db, rfp_id).filter((r) => !read.has(r.file));
}

/** The ids of the live requirements that came only from this one file (Read this file replaces the untouched ones). */
export function rowsFromFile(db: Db, rfp_id: string, package_item_id: string): string[] {
  return rowsByFile(db, rfp_id).filter((r) => r.file === package_item_id).map((r) => r.id);
}

/** Each live requirement whose citations all point at one file: its id and that file. A row a person added cites nothing and is left out. */
function rowsByFile(db: Db, rfp_id: string): Array<{ id: string; file: string }> {
  return citedFiles(db, rfp_id).flatMap((r) => (r.files.size === 1 && !r.files.has(null) ? [{ id: r.id, file: [...r.files][0]! }] : []));
}

/** D-652: each live requirement whose citations all point into these files, with the first of them. */
export function rowsOnlyFromFiles(db: Db, rfp_id: string, ids: ReadonlySet<string>): Array<{ id: string; file: string }> {
  return citedFiles(db, rfp_id).flatMap((r) => ([...r.files].every((f) => f !== null && ids.has(f)) ? [{ id: r.id, file: [...r.files][0]! }] : []));
}

/** Each live requirement that cites something, with the files its citations point at (null for a citation that is not a file). */
function citedFiles(db: Db, rfp_id: string): Array<{ id: string; files: Set<string | null> }> {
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
  return reqs.map((r) => ({ id: r.id, files: new Set(r.refs.map((id) => fileOf.get(id) ?? null)) }));
}

/** What "Read this file" does for one file, or why it can't: an addendum gets the addendum read, a file read for requirements gets the requirements read. */
export type FileRead = { kind: "addendum" | "requirements"; refusal?: undefined } | { kind?: undefined; refusal: string };

export function fileReadOf(db: Db, rfp_id: string, package_item_id: string, loaded?: Array<typeof package_items.$inferSelect>, before?: ReadBefore): FileRead {
  // A page asking about every file passes the rows, and what reads used, once.
  const rows = loaded ?? db.select().from(package_items).where(onPackage(rfp_id)).all();
  const item = rows.find((r) => r.package_item_id === package_item_id);
  if (!item) return { refusal: "No such file on this RFP." };
  if (rows.some((r) => r.supersedes_package_item_id === package_item_id)) return { refusal: "A later file replaces this one, so it is not read." };
  if (item.version_status === "reference") return { refusal: "A reference file is not read for anything." };
  if (!item.text_extracted_at) return { refusal: "This file has no text yet. Read the files first." };
  if (item.document_type === "addendum") return { kind: "addendum" };
  if (requirementFilesOf(rows, before ?? readBefore(db, rfp_id)).chosen.includes(package_item_id)) return { kind: "requirements" };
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
  const items = new Map(db.select().from(package_items).where(onPackage(rfp_id)).all().map((r) => [r.package_item_id, r] as const));
  return [...new Set(marks.map((e) => e.id!))].filter((id) => read.has(id) && items.get(id)?.requirements_source === true);
}
