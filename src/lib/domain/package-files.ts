import { and, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import type { Db } from "./db";
import { package_items } from "./schema";

/**
 * The files on an RFP's package: every reader that lists an RFP's files uses this, so a file taken off the package (Undo of
 * adding it, `removed_at`) is left out everywhere at once. A file read by its id (a citation, Undo) is still found.
 */
export const onPackage = (rfp_id: string): SQL => and(eq(package_items.rfp_id, rfp_id), isNull(package_items.removed_at))!;

/** Whether a file was taken off its package. A job that reads one file asks before it writes. */
export const removedFile = (db: Db, package_item_id: string): boolean =>
  !!db.select({ id: package_items.package_item_id }).from(package_items).where(and(eq(package_items.package_item_id, package_item_id), isNotNull(package_items.removed_at))).get();

/** The ids of an RFP's files taken off its package. */
export const removedFiles = (db: Db, rfp_id: string): Set<string> =>
  new Set(db.select({ id: package_items.package_item_id }).from(package_items).where(and(eq(package_items.rfp_id, rfp_id), isNotNull(package_items.removed_at))).all().map((r) => r.id));

/** Why a job that names a file stops when the file was taken off the package. */
export const FILE_REMOVED = "The file was taken off the package, so it was not read.";
