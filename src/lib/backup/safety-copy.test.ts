import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/domain/db";
import { backUpBeforeWriting, KEEP_SAFETY_COPIES, SafetyCopyRefused, safetyCopiesToRemove, safetyCopyName, takeSafetyCopy } from "./safety-copy";

let dir: string;
let dbFile: string;
let sqlite: Database.Database;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "safety-copy-"));
  dbFile = path.join(dir, "rfp.sqlite");
  sqlite = new Database(dbFile);
  sqlite.exec("create table t (x text); insert into t values ('kept');");
});

afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const backups = () => path.join(dir, "backups");
const at = (iso: string) => new Date(iso);
const listed = () => fs.readdirSync(backups()).sort();
const by = { actor_type: "user" as const, actor_id: "a.b" };

function plant(name: string, bytes = 8) {
  fs.mkdirSync(backups(), { recursive: true });
  fs.writeFileSync(path.join(backups(), name), Buffer.alloc(bytes));
}

const copiesIn = () => listed().filter((n) => n.startsWith("before-") && n.endsWith(".sqlite"));

describe("D-645 safety copies before a script writes", () => {
  it("runs again on the live volume with three copies already kept", async () => {
    // Live: 4.4 GB volume, 0.75 GB database, 0.4 GB of other files. Three kept copies leave about
    // 1.05 GB free, under the 1.5 GB (twice the database) the room check asks for.
    const db = fs.statSync(dbFile).size;
    const volume = Math.round((db * 4.4) / 0.75);
    const other = Math.round((db * 0.4) / 0.75);
    const free = () => volume - db - other - copiesIn().reduce((sum, n) => sum + fs.statSync(path.join(backups(), n)).size, 0);
    for (const d of ["10", "11", "12"]) plant(safetyCopyName("fix", at(`2026-12-${d}T10:00:00.000Z`)), db);
    expect(free()).toBeLessThan(db * 2);

    const r = await takeSafetyCopy(sqlite, dbFile, "license-facts", { now: at("2026-12-18T05:00:00.000Z"), freeBytes: free });

    expect(copiesIn()).toEqual([
      safetyCopyName("fix", at("2026-12-11T10:00:00.000Z")),
      safetyCopyName("fix", at("2026-12-12T10:00:00.000Z")),
      safetyCopyName("license-facts", at("2026-12-18T05:00:00.000Z")),
    ]);
    expect(r.removed.map((f) => path.basename(f))).toEqual([safetyCopyName("fix", at("2026-12-10T10:00:00.000Z"))]);
  });

  it("keeps the copy it just made, even when its name reads oldest", async () => {
    for (const d of ["10", "11", "12"]) plant(safetyCopyName("fix", at(`2026-12-${d}T10:00:00.000Z`)));
    const r = await takeSafetyCopy(sqlite, dbFile, "late-clock", { now: at("2020-01-01T00:00:00.000Z") });
    expect(fs.existsSync(r.copy)).toBe(true);
    expect(copiesIn()).toHaveLength(KEEP_SAFETY_COPIES);
    const copy = new Database(r.copy, { readonly: true });
    expect(copy.prepare("select x from t").get()).toEqual({ x: "kept" });
    copy.close();
  });

  it("counts every script's copies and leaves other files alone", async () => {
    plant(safetyCopyName("fix-a", at("2026-11-01T10:00:00.000Z")));
    plant(safetyCopyName("fix-b", at("2026-11-20T10:00:00.000Z")));
    plant(safetyCopyName("fix-a", at("2026-11-30T10:00:00.000Z")));
    plant(safetyCopyName("fix-c", at("2026-12-10T10:00:00.000Z")));
    plant("hosted.sqlite.pre-restore-20261101");
    plant(`${safetyCopyName("cut", at("2026-12-17T10:00:00.000Z"))}.part`);
    fs.mkdirSync(path.join(backups(), safetyCopyName("dir", at("2026-10-01T10:00:00.000Z"))));

    await takeSafetyCopy(sqlite, dbFile, "fix-d", { now: at("2026-12-18T05:00:00.000Z") });

    expect(listed()).toEqual(
      [
        safetyCopyName("dir", at("2026-10-01T10:00:00.000Z")),
        safetyCopyName("fix-a", at("2026-11-30T10:00:00.000Z")),
        safetyCopyName("fix-c", at("2026-12-10T10:00:00.000Z")),
        safetyCopyName("fix-d", at("2026-12-18T05:00:00.000Z")),
        "hosted.sqlite.pre-restore-20261101",
        `${safetyCopyName("cut", at("2026-12-17T10:00:00.000Z"))}.part`,
      ].sort(),
    );
  });

  it("removes nothing while fewer than three copies are kept", () => {
    expect(safetyCopiesToRemove([safetyCopyName("a", at("2026-11-01T10:00:00.000Z")), safetyCopyName("b", at("2026-11-02T10:00:00.000Z"))])).toEqual([]);
  });

  it("refuses without copying when the volume has too little room, keeping the newest two", async () => {
    for (const d of ["01", "02", "03", "04"]) plant(safetyCopyName("fix", at(`2026-11-${d}T10:00:00.000Z`)));
    await expect(takeSafetyCopy(sqlite, dbFile, "fix-e", { freeBytes: () => 0 })).rejects.toBeInstanceOf(SafetyCopyRefused);
    expect(copiesIn()).toEqual([safetyCopyName("fix", at("2026-11-03T10:00:00.000Z")), safetyCopyName("fix", at("2026-11-04T10:00:00.000Z"))]);
  });

  it("stops when the bucket backup fails, and keeps three copies once it is taken", async () => {
    for (const d of ["01", "02", "03"]) plant(safetyCopyName("fix", at(`2026-11-${d}T10:00:00.000Z`)));
    const failing = () => Promise.reject(new Error("bucket down"));
    await expect(backUpBeforeWriting(sqlite, {} as Db, dbFile, "fix-e", by, { bucket: failing })).rejects.toBeInstanceOf(SafetyCopyRefused);
    const r = await backUpBeforeWriting(sqlite, {} as Db, dbFile, "fix-f", by, { bucket: async () => "rfx-backups/x.tar.gz" });
    expect(r.bucketKey).toBe("rfx-backups/x.tar.gz");
    expect(copiesIn()).toHaveLength(KEEP_SAFETY_COPIES);
  });
});
