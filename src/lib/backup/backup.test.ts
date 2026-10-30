import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { backupDue, backupOn, backupProblem, backupsNotRunning, backupState, checkBackup, keyFor, KEEP_DAILY, KEEP_WEEKLY, PREFIX, runBackup, toPrune } from "./backup";
import type { BucketConfig } from "./s3";

const CHICAGO = "America/Chicago";

describe("backupOn", () => {
  const bucket = { BUCKET: "b", ENDPOINT: "https://s3.example", ACCESS_KEY_ID: "k", SECRET_ACCESS_KEY: "s" };
  it("runs on the live site once the bucket is set", () => {
    expect(backupOn({})).toBe(false);
    expect(backupOn(bucket)).toBe(true);
    expect(backupOn({ ...bucket, RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(true);
    expect(backupOn({ ...bucket, BACKUP: "off" })).toBe(false);
  });

  it("stays off on a staging copy unless asked", () => {
    expect(backupOn({ ...bucket, RAILWAY_ENVIRONMENT_NAME: "staging" })).toBe(false);
    expect(backupOn({ ...bucket, RAILWAY_ENVIRONMENT_NAME: "staging", BACKUP: "on" })).toBe(true);
  });
});

describe("backupsNotRunning", () => {
  const bucket = { BUCKET: "b", ENDPOINT: "https://s3.example", ACCESS_KEY_ID: "k", SECRET_ACCESS_KEY: "s" };
  const live = { RAILWAY_ENVIRONMENT_NAME: "production" };
  const now = new Date("2026-10-09T12:00:00Z");
  const withLast = (at: string) => {
    const db = openDb(":memory:");
    db.insert(S.settings).values({ key: "backup_last", value: { last: { at, key: "k", bytes: 1, kept: 1 } } }).run();
    return db;
  };

  it("stays quiet where no backup is meant to run", () => {
    const db = openDb(":memory:");
    expect(backupsNotRunning(db, {}, now)).toBeNull();
    expect(backupsNotRunning(db, { RAILWAY_ENVIRONMENT_NAME: "staging" }, now)).toBeNull();
  });

  it("speaks on the live site while there is no bucket, or backups are switched off", () => {
    const db = openDb(":memory:");
    expect(backupsNotRunning(db, live, now)?.reason).toMatch(/No backup bucket/);
    expect(backupsNotRunning(db, { ...live, ...bucket, BACKUP: "off" }, now)?.reason).toMatch(/switched off/);
    expect(backupsNotRunning(db, { BACKUP: "on" }, now)?.reason).toMatch(/No backup bucket/);
  });

  it("speaks until the first backup, and again once the last good one is two days old", () => {
    expect(backupsNotRunning(openDb(":memory:"), { ...live, ...bucket }, now)?.reason).toMatch(/No backup has been made/);
    expect(backupsNotRunning(withLast("2026-10-08T08:10:00Z"), { ...live, ...bucket }, now)).toBeNull();
    const stale = backupsNotRunning(withLast("2026-10-07T08:10:00Z"), { ...live, ...bucket }, now);
    expect(stale).toEqual({ reason: expect.stringMatching(/more than two days/), lastAt: "2026-10-07T08:10:00Z" });
  });
});

describe("backupDue", () => {
  // 3 a.m. Central on 1 October 2026 (daylight time) is 08:00Z.
  it("waits for 3 a.m. on the team's clock", () => {
    expect(backupDue(null, new Date("2026-10-01T07:59:00Z"), CHICAGO)).toBe(false);
    expect(backupDue(null, new Date("2026-10-01T08:01:00Z"), CHICAGO)).toBe(true);
  });

  it("runs once a night", () => {
    expect(backupDue("2026-10-01T08:00:30Z", new Date("2026-10-01T20:00:00Z"), CHICAGO)).toBe(false);
    expect(backupDue("2026-09-30T08:00:30Z", new Date("2026-10-01T20:00:00Z"), CHICAGO)).toBe(true);
    // A Back up now at 1 a.m. doesn't count as tonight's.
    expect(backupDue("2026-10-01T06:00:00Z", new Date("2026-10-01T08:30:00Z"), CHICAGO)).toBe(true);
  });

  it("names a pack by the team's day", () => {
    expect(keyFor(new Date("2026-10-01T03:00:00Z"), CHICAGO)).toBe(`${PREFIX}2026-09-30.tar.gz`);
  });
});

describe("toPrune", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 9, 1) - n * 86_400_000).toISOString().slice(0, 10);
  const keys = Array.from({ length: 120 }, (_, n) => `${PREFIX}${day(n)}.tar.gz`);

  it("keeps two weeks of nights and eight Mondays before them", () => {
    const gone = new Set(toPrune(keys));
    const kept = keys.filter((k) => !gone.has(k));
    expect(kept.length).toBe(KEEP_DAILY + KEEP_WEEKLY);
    expect(kept.slice(0, KEEP_DAILY)).toEqual(keys.slice(0, KEEP_DAILY));
    for (const k of kept.slice(KEEP_DAILY)) expect(new Date(`${k.slice(PREFIX.length, PREFIX.length + 10)}T12:00:00Z`).getUTCDay()).toBe(1);
  });

  it("never touches keys it did not write", () => {
    expect(toPrune([...keys, `${PREFIX}notes.txt`, `${PREFIX}2020-01-01.manual.tar.gz`])).not.toContain(`${PREFIX}notes.txt`);
    expect(toPrune(keys.slice(0, 5))).toEqual([]);
  });
});

/** A bucket in memory that answers the four S3 calls the backup makes, path style. */
function fakeBucket() {
  const objects = new Map<string, Buffer>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const key = decodeURIComponent(url.pathname.replace(/^\/bucket\/?/, ""));
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=key/")) return res.writeHead(403).end("<Code>AccessDenied</Code>");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "PUT") {
        objects.set(key, Buffer.concat(chunks));
        return res.writeHead(200).end();
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return res.writeHead(204).end();
      }
      if (url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const rows = [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.length}</Size></Contents>`);
        return res.writeHead(200).end(`<ListBucketResult><IsTruncated>false</IsTruncated>${rows.join("")}</ListBucketResult>`);
      }
      const body = objects.get(key);
      if (!body) return res.writeHead(404).end("<Code>NoSuchKey</Code>");
      res.writeHead(200).end(body);
    });
  });
  return { server, objects };
}

describe("a backup and its restore test", () => {
  const { server, objects } = fakeBucket();
  let cfg: BucketConfig;
  let dataDir: string;

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    cfg = { bucket: "bucket", endpoint: `http://127.0.0.1:${port}`, region: "auto", accessKeyId: "key", secretAccessKey: "secret", style: "path" };
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-backup-test-"));
    fs.mkdirSync(path.join(dataDir, "packages", "rfp-1"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "packages", "rfp-1", "answer.docx"), "word");
    fs.mkdirSync(path.join(dataDir, "library"));
    fs.writeFileSync(path.join(dataDir, "library", "deck.pdf"), "pdf");
    // D-218: a file attached in Ask, kept in its own folder by its id.
    fs.mkdirSync(path.join(dataDir, "ask", "f-1"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "ask", "f-1", "f-1.pdf"), "attached");
    fs.writeFileSync(path.join(dataDir, "rfp.sqlite"), "the live file never goes in by name");
  });

  afterAll(() => {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("puts a pack in the bucket, then opens it and counts what it holds", async () => {
    const db = openDb(":memory:");
    const now = new Date("2026-10-01T08:30:00Z");
    const record = await runBackup(db, { cfg, now, dataDir });
    expect(record.key).toBe(keyFor(now));
    expect(record.bytes).toBe(objects.get(record.key)?.length);
    expect(record.kept).toBe(1);
    expect(backupState(db).last).toEqual(record);

    const check = await checkBackup(db, { cfg, now });
    expect(check).toMatchObject({ key: record.key, ok: true, files: 3, problem: null });
    expect(backupState(db).check).toEqual(check);
  });

  it("prunes old packs as it goes", async () => {
    const db = openDb(":memory:");
    for (let n = 1; n <= KEEP_DAILY + 2; n++) objects.set(`${PREFIX}2026-08-${String(n).padStart(2, "0")}.tar.gz`, Buffer.from("old"));
    await runBackup(db, { cfg, now: new Date("2026-10-02T08:30:00Z"), dataDir });
    const left = [...objects.keys()].filter((k) => k.startsWith(PREFIX)).sort();
    expect(left.length).toBeLessThan(KEEP_DAILY + 4);
    expect(left).toContain(`${PREFIX}2026-10-01.tar.gz`);
    // 3 August 2026 is a Monday past the daily window: kept as a weekly.
    expect(left).toContain(`${PREFIX}2026-08-03.tar.gz`);
  });

  const backupEvents = (db: Db) =>
    db.select().from(S.workflow_events).all().filter((e) => e.event_type.startsWith("backup."));

  it("puts each run and check on the record, with the day and counts and never the bucket", async () => {
    const db = openDb(":memory:");
    const now = new Date("2026-10-03T08:30:00Z");
    await runBackup(db, { cfg, now, dataDir });
    await checkBackup(db, { cfg, now, by: { actor_type: "user", actor_id: "nikki.parker" } });
    const [ran, checked] = backupEvents(db);
    expect(ran).toMatchObject({ event_type: "backup.ran", actor_type: "system", actor_id: "backup", new_state: "ok", event_at: now.toISOString() });
    expect(ran.metadata).toMatchObject({ ok: true, day: keyFor(now).slice(PREFIX.length, PREFIX.length + 10), kept: expect.any(Number), bytes: expect.any(Number) });
    expect(checked).toMatchObject({ event_type: "backup.checked", actor_type: "user", actor_id: "nikki.parker", new_state: "ok" });
    expect(checked.metadata).toMatchObject({ ok: true, files: 3, problem: null });
    const text = JSON.stringify(backupEvents(db));
    for (const secret of [cfg.bucket, cfg.endpoint, cfg.accessKeyId, cfg.secretAccessKey, PREFIX]) expect(text).not.toContain(secret);
  });

  it("records a failed nightly run once until one works, and every failed press", async () => {
    const db = openDb(":memory:");
    const bad = { ...cfg, accessKeyId: "wrong" };
    const at = (h: number) => new Date(`2026-10-04T${String(h).padStart(2, "0")}:00:00Z`);
    for (const h of [8, 9, 10]) await expect(runBackup(db, { cfg: bad, now: at(h), dataDir })).rejects.toThrow();
    expect(backupEvents(db).map((e) => e.new_state)).toEqual(["failed"]);
    expect(backupEvents(db)[0].metadata).toMatchObject({ ok: false, problem: expect.stringMatching(/^The backup bucket refused the upload of rfx-backups\/2026-10-04\.tar\.gz \(403 AccessDenied\)\.$/) });

    // The same refusal on the next night (another pack name) is still the same problem.
    await expect(runBackup(db, { cfg: bad, now: new Date("2026-10-05T09:00:00Z"), dataDir })).rejects.toThrow();
    expect(backupEvents(db)).toHaveLength(1);
    // A different problem (the bucket's variables removed) is said once more.
    await expect(runBackup(db, { cfg: null, now: at(10), dataDir })).rejects.toThrow("No backup bucket is set up.");
    await expect(runBackup(db, { cfg: null, now: at(11), dataDir })).rejects.toThrow();
    expect(backupEvents(db).map((e) => (e.metadata as { problem: string }).problem)).toEqual([expect.stringMatching(/^The backup bucket refused/), "No backup bucket is set up."]);

    await expect(runBackup(db, { cfg: bad, now: at(11), dataDir, by: { actor_type: "user", actor_id: "connor" } })).rejects.toThrow();
    await runBackup(db, { cfg, now: at(12), dataDir });
    await expect(runBackup(db, { cfg: bad, now: at(13), dataDir })).rejects.toThrow();
    expect(backupEvents(db).map((e) => `${e.actor_id}:${e.new_state}`)).toEqual(["backup:failed", "backup:failed", "connor:failed", "backup:ok", "backup:failed"]);
    // The good run says how many tries failed before it, recorded or not.
    expect(backupEvents(db)[3].metadata).toMatchObject({ ok: true, after_failed_tries: 7 });
    expect(backupState(db).failed_tries).toBe(1);
    expect(JSON.stringify(backupEvents(db))).not.toContain("wrong");
  });

  it("records a failed check, and a missing bucket", async () => {
    const db = openDb(":memory:");
    const now = new Date("2026-10-05T08:30:00Z");
    await expect(checkBackup(db, { cfg, key: `${PREFIX}1999-01-01.tar.gz`, now })).rejects.toThrow();
    await expect(runBackup(db, { cfg: null, now, dataDir })).rejects.toThrow("No backup bucket is set up.");
    expect(backupEvents(db).map((e) => [e.event_type, e.new_state, (e.metadata as { problem: string }).problem])).toEqual([
      ["backup.checked", "failed", expect.stringMatching(/^The backup bucket refused/)],
      ["backup.ran", "failed", "No backup bucket is set up."],
    ]);
  });

  it("reports a refusal without the keys", async () => {
    const db = openDb(":memory:");
    const bad = { ...cfg, accessKeyId: "wrong" };
    await expect(runBackup(db, { cfg: bad, now: new Date(), dataDir })).rejects.toThrow(/The backup bucket refused the upload .* \(403 AccessDenied\)/);
    await expect(runBackup(db, { cfg: bad, now: new Date(), dataDir })).rejects.not.toThrow(/wrong|secret/);
  });
});

describe("backupProblem", () => {
  it("keeps the backup's own sentences and says anything else in general terms", () => {
    expect(backupProblem(new Error("The bucket holds no backup yet."))).toBe("The bucket holds no backup yet.");
    expect(backupProblem(new TypeError("fetch failed: getaddrinfo ENOTFOUND my-bucket.example"))).toBe("The backup bucket could not be reached. Check its variables on the web service in Railway.");
    expect(backupProblem("odd")).toMatch(/^The backup bucket could not be reached/);
  });
});
