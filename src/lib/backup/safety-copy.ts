import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { backupNow, backupOn, type BackupBy } from "./backup";

// D-645: every script's before-*.sqlite copies share one count; once a new one is saved only the newest
// three stay, the new one always among them. Other files in the folder and the bucket are never touched.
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
}

const volumeFree = (dir: string) => {
  const disk = fs.statfsSync(dir);
  return disk.bavail * disk.bsize;
};

export async function takeSafetyCopy(
  sqlite: Database.Database,
  dbFile: string,
  label: string,
  opts: { now?: Date; freeBytes?: (dir: string) => number } = {},
): Promise<SafetyCopy> {
  const dir = path.join(path.dirname(path.resolve(dbFile)), "backups");
  fs.mkdirSync(dir, { recursive: true });
  const size = fs.statSync(path.resolve(dbFile)).size;
  const free = (opts.freeBytes ?? volumeFree)(dir);
  if (free < size * 2) {
    throw new SafetyCopyRefused(
      `The volume has ${Math.round(free / 1e6)} MB free and the database is ${Math.round(size / 1e6)} MB, too little room for a safe copy. Nothing was written.`,
    );
  }
  const name = safetyCopyName(label, opts.now ?? new Date());
  const copy = path.join(dir, name);
  try {
    await sqlite.backup(copy);
  } catch (error) {
    // A cut-off copy must never count as the newest and push a whole one out.
    fs.rmSync(copy, { force: true });
    throw new SafetyCopyRefused(`The safety copy failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
  }
  const removed: string[] = [];
  for (const old of safetyCopiesToRemove(fs.readdirSync(dir), name)) {
    const file = path.join(dir, old);
    if (!fs.statSync(file).isFile()) continue;
    fs.rmSync(file);
    removed.push(file);
  }
  return { copy, removed };
}

export interface BackedUp extends SafetyCopy {
  bucketKey: string | null;
}

export async function backUpBeforeWriting(
  sqlite: Database.Database,
  db: Db,
  dbFile: string,
  label: string,
  by: BackupBy,
): Promise<BackedUp> {
  const copied = await takeSafetyCopy(sqlite, dbFile, label);
  if (!backupOn()) return { ...copied, bucketKey: null };
  try {
    return { ...copied, bucketKey: (await backupNow(db, by)).key };
  } catch (error) {
    throw new SafetyCopyRefused(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function backedUpLines(r: SafetyCopy & { bucketKey?: string | null }): string[] {
  const lines = [`Copied the database to ${r.copy}.`];
  if (r.removed.length) lines.push(`Removed ${r.removed.length} older safety ${r.removed.length === 1 ? "copy" : "copies"} (the newest ${KEEP_SAFETY_COPIES} stay): ${r.removed.map((f) => path.basename(f)).join(", ")}.`);
  if (r.bucketKey === null) lines.push("Bucket backups are off here, so the copy above is the only backup.");
  else if (r.bucketKey) lines.push(`Bucket backup taken: ${r.bucketKey}.`);
  return lines;
}
