import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { bucketConfig, getFile, list, putFile, remove, type BucketConfig } from "./s3";

const run = promisify(execFile);

/**
 * Nightly backups off the volume (D-165). Railway's Hobby plan has no volume backups, and the
 * database and every file live on one volume. Each night the app packs a consistent copy of the
 * database with the files people added (the same pack scripts/start-hosted.sh restores) and puts
 * it in a storage bucket. Off until the bucket's variables are set; BACKUP=off stops it.
 */
export const PREFIX = "rfx-backups/";
export const RUN_AT = "03:00";
/** Every night for two weeks, then one a week (Mondays) for two months. */
export const KEEP_DAILY = 14;
export const KEEP_WEEKLY = 8;
/** The folders under data/ that hold what people added. Exports and uploads are records too. */
export const FOLDERS = ["packages", "intake", "library", "uploads", "exports"] as const;

const STATE_KEY = "backup_last";

export interface BackupRecord {
  at: string;
  key: string;
  bytes: number;
  kept: number;
}

export interface BackupCheck {
  at: string;
  key: string;
  ok: boolean;
  /** What the copy holds, set against the live database. */
  rfps: number;
  entries: number;
  files: number;
  live: { rfps: number; entries: number };
  problem: string | null;
}

interface State {
  last?: BackupRecord;
  check?: BackupCheck;
}

/**
 * On once the bucket is set, on the live site only: a staging copy duplicated from production
 * carries the same variables and would write over the live backups. BACKUP=on or off overrides.
 */
export function backupOn(env: Record<string, string | undefined> = process.env): boolean {
  if (env.BACKUP === "off" || bucketConfig(env) === null) return false;
  return env.BACKUP === "on" || !env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT_NAME === "production";
}

/** How long the last good backup may age before the keeper is told (G-01b): two missed nights. */
export const STALE_AFTER_MS = 48 * 3_600_000;

/**
 * G-01b. Why backups aren't protecting the live site right now, or null while they are. Only where
 * a backup is meant to run (the live site, or BACKUP=on), so a staging copy or a laptop stays quiet.
 * A run that failed is the background_stalled act's to tell; this covers what never fails loudly:
 * no bucket, BACKUP=off, or no good copy for two days.
 */
export function backupsNotRunning(db: Db, env: Record<string, string | undefined> = process.env, now = new Date()): { reason: string; lastAt: string | null } | null {
  if (env.BACKUP !== "on" && env.RAILWAY_ENVIRONMENT_NAME !== "production") return null;
  const lastAt = backupState(db).last?.at ?? null;
  if (env.BACKUP === "off") return { reason: "Backups are switched off on the server, so nothing is copied off the volume.", lastAt };
  if (bucketConfig(env) === null) return { reason: "No backup bucket is set up, so nothing is copied off the volume.", lastAt };
  if (!lastAt) return { reason: "No backup has been made yet.", lastAt };
  if (now.getTime() - new Date(lastAt).getTime() > STALE_AFTER_MS) return { reason: "The last good backup is more than two days old.", lastAt };
  return null;
}

export function backupState(db: Db): State {
  const row = db.select().from(settings).where(eq(settings.key, STATE_KEY)).get();
  return (row?.value as State | undefined) ?? {};
}

function saveState(db: Db, patch: State, now = new Date()) {
  const value = { ...backupState(db), ...patch };
  const at = now.toISOString();
  db.insert(settings).values({ key: STATE_KEY, value, updated_at: at }).onConflictDoUpdate({ target: settings.key, set: { value, updated_at: at } }).run();
}

/** Whether tonight's run is due: past 3 a.m. on the team's clock and nothing made since. */
export function backupDue(last: string | null | undefined, now = new Date(), zone = teamZone()): boolean {
  const mark = zonedWallToUtc(dayInZone(now, zone), RUN_AT, zone);
  if (now < mark) return false;
  return !last || new Date(last) < mark;
}

/** The key for a night's pack, named by the team's calendar day. */
export const keyFor = (now: Date, zone = teamZone()) => `${PREFIX}${dayInZone(now, zone)}.tar.gz`;

const dayOf = (key: string) => key.slice(PREFIX.length, PREFIX.length + 10);

/** The keys to delete: all but the newest KEEP_DAILY, and the newest KEEP_WEEKLY Mondays beyond them. */
export function toPrune(keys: string[]): string[] {
  const ours = keys.filter((k) => /^\d{4}-\d{2}-\d{2}\.tar\.gz$/.test(k.slice(PREFIX.length))).sort().reverse();
  const older = ours.slice(KEEP_DAILY);
  const mondays = older.filter((k) => new Date(`${dayOf(k)}T12:00:00Z`).getUTCDay() === 1).slice(0, KEEP_WEEKLY);
  return older.filter((k) => !mondays.includes(k));
}

/** A consistent copy of the database plus the files, as one .tar.gz in a temporary folder. */
export async function packTo(db: Db, dir: string, dataDir = path.resolve("data")): Promise<string> {
  const stage = path.join(dir, "stage");
  fs.mkdirSync(stage, { recursive: true });
  const copy = path.join(stage, "hosted.sqlite");
  // SQLite's online backup: safe while the site writes, and the copy needs no -wal file.
  await db.$client.backup(copy);
  const check = new Database(copy);
  check.pragma("journal_mode = DELETE");
  const ok = check.pragma("integrity_check", { simple: true });
  check.close();
  if (ok !== "ok") throw new Error(`The database copy failed its integrity check (${String(ok).slice(0, 120)}).`);
  const folders = FOLDERS.filter((f) => fs.existsSync(path.join(dataDir, f)));
  const out = path.join(dir, "backup.tar.gz");
  await run("tar", ["czf", out, "-C", stage, "hosted.sqlite", ...(folders.length ? ["-C", dataDir, ...folders] : [])], { maxBuffer: 16 * 1024 * 1024 });
  return out;
}

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "rfx-backup-"));

/** Packs, uploads, prunes, and records it. Throws on any failure; the caller records that too. */
export async function runBackup(db: Db, opts: { cfg?: BucketConfig | null; now?: Date; dataDir?: string } = {}): Promise<BackupRecord> {
  const cfg = opts.cfg ?? bucketConfig();
  if (!cfg) throw new Error("No backup bucket is set up.");
  const now = opts.now ?? new Date();
  const dir = scratch();
  try {
    const file = await packTo(db, dir, opts.dataDir);
    const key = keyFor(now);
    const bytes = await putFile(cfg, key, file);
    const keys = (await list(cfg, PREFIX)).map((o) => o.key);
    const gone = toPrune(keys);
    for (const k of gone) await remove(cfg, k);
    const record: BackupRecord = { at: now.toISOString(), key, bytes, kept: keys.length - gone.length };
    saveState(db, { last: record }, now);
    return record;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The newest backup in the bucket, or null. */
export async function latestKey(cfg: BucketConfig): Promise<string | null> {
  const keys = (await list(cfg, PREFIX)).map((o) => o.key).filter((k) => k.endsWith(".tar.gz")).sort();
  return keys.at(-1) ?? null;
}

const count = (d: Database.Database, table: string) => (d.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/**
 * A restore test that leaves the site alone: downloads a backup to a temporary folder, unpacks
 * it, opens the database copy, checks its integrity and counts what it holds against the live
 * database. A real restore is scripts/restore-backup.ts.
 */
export async function checkBackup(db: Db, opts: { cfg?: BucketConfig | null; key?: string; now?: Date } = {}): Promise<BackupCheck> {
  const cfg = opts.cfg ?? bucketConfig();
  if (!cfg) throw new Error("No backup bucket is set up.");
  const key = opts.key ?? (await latestKey(cfg));
  if (!key) throw new Error("The bucket holds no backup yet.");
  const now = opts.now ?? new Date();
  const dir = scratch();
  const live = { rfps: count(db.$client, "rfp_opportunities"), entries: count(db.$client, "content_items") };
  try {
    const file = path.join(dir, "backup.tar.gz");
    await getFile(cfg, key, file);
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    await run("tar", ["xzf", file, "-C", out], { maxBuffer: 16 * 1024 * 1024 });
    const copy = path.join(out, "hosted.sqlite");
    if (!fs.existsSync(copy)) throw new Error("The backup has no database in it.");
    const d = new Database(copy, { readonly: true });
    let result: BackupCheck;
    try {
      const integrity = String(d.pragma("integrity_check", { simple: true }));
      const files = FOLDERS.reduce((n, f) => n + countFiles(path.join(out, f)), 0);
      const rfps = count(d, "rfp_opportunities");
      const entries = count(d, "content_items");
      const problem = integrity !== "ok" ? `The database copy failed its integrity check.` : rfps === 0 && live.rfps > 0 ? "The copy holds no RFPs." : null;
      result = { at: now.toISOString(), key, ok: problem === null, rfps, entries, files, live, problem };
    } finally {
      d.close();
    }
    saveState(db, { check: result }, now);
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function countFiles(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1), 0);
}

let running = false;

/** The nightly tick: runs when due, one at a time. Returns null when it didn't run. */
export async function maybeBackup(db: Db, now = new Date()): Promise<BackupRecord | null> {
  if (running || !backupOn() || !backupDue(backupState(db).last?.at, now)) return null;
  running = true;
  try {
    return await runBackup(db, { now });
  } finally {
    running = false;
  }
}

/** For the Back up now button: the same run, whatever the hour. */
export async function backupNow(db: Db): Promise<BackupRecord> {
  if (!backupOn()) throw new Error("Backups are off on this copy.");
  if (running) throw new Error("A backup is already running.");
  running = true;
  try {
    return await runBackup(db);
  } finally {
    running = false;
  }
}
