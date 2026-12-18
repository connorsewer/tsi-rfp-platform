import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { backupNow, backupOn, type BackupBy } from "./backup";

// D-645: every script's before-*.sqlite copies share one count; once a new one is saved (and the bucket
// backup taken, where backups run) only the newest three stay, the new one always among them.
export const KEEP_SAFETY_COPIES = 3;

export class SafetyCopyRefused extends Error {}

const STAMP = /^before-.+-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.sqlite$/;

export const safetyCopyName = (label: string, now: Date) => `before-${label}-${now.toISOString().replace(/[:.]/g, "-")}.sqlite`;

export function safetyCopiesToRemove(names: string[], justMade: string, keep = KEEP_SAFETY_COPIES): string[] {
  const others = names
    .filter((n) => n !== justMade)
    .map((n) => ({ n, stamp: STAMP.exec(n)?.[1] }))
    .filter((c): c is { n: string; stamp: string } => c.stamp !== undefined)
    .sort((a, b) => b.stamp.localeCompare(a.stamp) || b.n.localeCompare(a.n));
  return others.slice(Math.max(keep, 1) - 1).map((c) => c.n);
}

export interface SafetyCopy {
  copy: string;
  removed: string[];
  notRemoved: string[];
}

const volumeFree = (dir: string) => {
  const disk = fs.statfsSync(dir);
  return disk.bavail * disk.bsize;
};

async function copyOnly(sqlite: Database.Database, dbFile: string, label: string, opts: { now?: Date; freeBytes?: (dir: string) => number }): Promise<string> {
  const dir = path.join(path.dirname(path.resolve(dbFile)), "backups");
  fs.mkdirSync(dir, { recursive: true });
  const size = fs.statSync(path.resolve(dbFile)).size;
  const free = (opts.freeBytes ?? volumeFree)(dir);
  if (free < size * 2) {
    throw new SafetyCopyRefused(
      `The volume has ${Math.round(free / 1e6)} MB free and the database is ${Math.round(size / 1e6)} MB, too little room for a safe copy. Nothing was written.`,
    );
  }
  const copy = path.join(dir, safetyCopyName(label, opts.now ?? new Date()));
  // Written under a name the keep rule never reads, so a copy cut off by a kill never counts as the newest.
  const part = `${copy}.part`;
  try {
    await sqlite.backup(part);
    fs.renameSync(part, copy);
  } catch (error) {
    fs.rmSync(part, { force: true });
    throw new SafetyCopyRefused(`The safety copy failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
  }
  return copy;
}

// A copy that cannot be removed (another run took it, or root owns it) is reported, never a reason to stop.
function pruneSafetyCopies(copy: string): Omit<SafetyCopy, "copy"> {
  const dir = path.dirname(copy);
  const removed: string[] = [];
  const notRemoved: string[] = [];
  for (const old of safetyCopiesToRemove(fs.readdirSync(dir), path.basename(copy))) {
    const file = path.join(dir, old);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.rmSync(file);
      removed.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") notRemoved.push(file);
    }
  }
  return { removed, notRemoved };
}

export async function takeSafetyCopy(
  sqlite: Database.Database,
  dbFile: string,
  label: string,
  opts: { now?: Date; freeBytes?: (dir: string) => number } = {},
): Promise<SafetyCopy> {
  const copy = await copyOnly(sqlite, dbFile, label, opts);
  return { copy, ...pruneSafetyCopies(copy) };
}

export interface BackedUp extends SafetyCopy {
  /** Null where bucket backups do not run (a laptop copy). */
  bucketKey: string | null;
}

export async function backUpBeforeWriting(
  sqlite: Database.Database,
  db: Db,
  dbFile: string,
  label: string,
  by: BackupBy,
  opts: { now?: Date; freeBytes?: (dir: string) => number; bucket?: () => Promise<string> | null } = {},
): Promise<BackedUp> {
  const copy = await copyOnly(sqlite, dbFile, label, opts);
  const bucket = opts.bucket ?? (backupOn() ? async () => (await backupNow(db, by)).key : null);
  let bucketKey: string | null = null;
  if (bucket) {
    try {
      bucketKey = await bucket();
    } catch (error) {
      throw new SafetyCopyRefused(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { copy, bucketKey, ...pruneSafetyCopies(copy) };
}

export function backedUpLines(r: SafetyCopy & { bucketKey?: string | null }): string[] {
  const lines = [`Copied the database to ${r.copy}.`];
  if (r.bucketKey === null) lines.push("Bucket backups are off here, so the copy above is the only backup.");
  else if (r.bucketKey) lines.push(`Bucket backup taken: ${r.bucketKey}.`);
  if (r.removed.length) lines.push(`Removed ${r.removed.length} older safety ${r.removed.length === 1 ? "copy" : "copies"} (the newest ${KEEP_SAFETY_COPIES} stay): ${r.removed.map((f) => path.basename(f)).join(", ")}.`);
  if (r.notRemoved.length) lines.push(`Could not remove ${r.notRemoved.map((f) => path.basename(f)).join(", ")}; remove ${r.notRemoved.length === 1 ? "it" : "them"} by hand when there is time.`);
  return lines;
}
