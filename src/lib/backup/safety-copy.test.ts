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

function plant(name: string) {
  fs.mkdirSync(backups(), { recursive: true });
  fs.writeFileSync(path.join(backups(), name), "old copy");
}

describe("D-645 safety copies before a script writes", () => {
  it("never removes the copy it just made, even when its name reads oldest", () => {
    const made = safetyCopyName("late-clock", at("2020-01-01T00:00:00.000Z"));
    const names = [made, ...["01", "02", "03", "04"].map((d) => safetyCopyName("other", at(`2026-12-${d}T00:00:00.000Z`)))];
    const removed = safetyCopiesToRemove(names, made);
    expect(removed).not.toContain(made);
    expect(names.length - removed.length).toBe(KEEP_SAFETY_COPIES);
  });

  it("keeps the newest three across every script's copies and leaves other files alone", async () => {
    plant(safetyCopyName("fix-a", at("2026-11-01T10:00:00.000Z")));
    plant(safetyCopyName("fix-b", at("2026-11-20T10:00:00.000Z")));
    plant(safetyCopyName("fix-a", at("2026-11-30T10:00:00.000Z")));
    plant(safetyCopyName("fix-c", at("2026-12-10T10:00:00.000Z")));
    plant("hosted.sqlite.pre-restore-20261101");
    plant("notes.txt");

    const r = await takeSafetyCopy(sqlite, dbFile, "license-facts", { now: at("2026-12-18T05:00:00.000Z") });

    expect(listed()).toEqual([
      safetyCopyName("fix-a", at("2026-11-30T10:00:00.000Z")),
      safetyCopyName("fix-c", at("2026-12-10T10:00:00.000Z")),
      safetyCopyName("license-facts", at("2026-12-18T05:00:00.000Z")),
      "hosted.sqlite.pre-restore-20261101",
      "notes.txt",
    ].sort());
    expect(r.removed.map((p) => path.basename(p)).sort()).toEqual([
      safetyCopyName("fix-a", at("2026-11-01T10:00:00.000Z")),
      safetyCopyName("fix-b", at("2026-11-20T10:00:00.000Z")),
    ].sort());
    const copy = new Database(r.copy, { readonly: true });
    expect(copy.prepare("select x from t").get()).toEqual({ x: "kept" });
    copy.close();
  });

  it("removes nothing when there are three or fewer copies", async () => {
    plant(safetyCopyName("fix-a", at("2026-11-01T10:00:00.000Z")));
    const r = await takeSafetyCopy(sqlite, dbFile, "fix-b", { now: at("2026-12-18T05:00:00.000Z") });
    expect(r.removed).toEqual([]);
    expect(listed()).toHaveLength(2);
  });

  it("refuses before copying or removing anything when the volume has too little room", async () => {
    plant(safetyCopyName("fix-a", at("2026-11-01T10:00:00.000Z")));
    plant(safetyCopyName("fix-b", at("2026-11-02T10:00:00.000Z")));
    plant(safetyCopyName("fix-c", at("2026-11-03T10:00:00.000Z")));
    plant(safetyCopyName("fix-d", at("2026-11-04T10:00:00.000Z")));
    const before = listed();
    await expect(takeSafetyCopy(sqlite, dbFile, "fix-e", { freeBytes: () => 0 })).rejects.toBeInstanceOf(SafetyCopyRefused);
    expect(listed()).toEqual(before);
  });

  it("removes no older copy when the bucket backup fails", async () => {
    for (const d of ["01", "02", "03", "04"]) plant(safetyCopyName("fix", at(`2026-11-${d}T10:00:00.000Z`)));
    const old = listed();
    const failing = () => Promise.reject(new Error("bucket down"));
    await expect(backUpBeforeWriting(sqlite, {} as Db, dbFile, "fix-e", { actor_type: "user", actor_id: "a.b" }, { bucket: failing })).rejects.toBeInstanceOf(SafetyCopyRefused);
    expect(listed().filter((n) => old.includes(n))).toEqual(old);
  });

  it("keeps the newest three once the bucket backup is taken", async () => {
    for (const d of ["01", "02", "03", "04"]) plant(safetyCopyName("fix", at(`2026-11-${d}T10:00:00.000Z`)));
    const r = await backUpBeforeWriting(sqlite, {} as Db, dbFile, "fix-e", { actor_type: "user", actor_id: "a.b" }, { bucket: async () => "rfx-backups/x.tar.gz" });
    expect(r.bucketKey).toBe("rfx-backups/x.tar.gz");
    expect(listed()).toHaveLength(KEEP_SAFETY_COPIES);
  });

  it("never counts a cut-off copy, and never removes a folder", async () => {
    plant(`${safetyCopyName("cut", at("2026-12-17T10:00:00.000Z"))}.part`);
    for (const d of ["01", "02", "03"]) plant(safetyCopyName("fix", at(`2026-11-${d}T10:00:00.000Z`)));
    fs.mkdirSync(path.join(backups(), safetyCopyName("dir", at("2026-10-01T10:00:00.000Z"))));
    const r = await takeSafetyCopy(sqlite, dbFile, "fix-e", { now: at("2026-12-18T05:00:00.000Z") });
    expect(r.removed.map((f) => path.basename(f))).toEqual([safetyCopyName("fix", at("2026-11-01T10:00:00.000Z"))]);
    expect(listed()).toContain(`${safetyCopyName("cut", at("2026-12-17T10:00:00.000Z"))}.part`);
    expect(listed().filter((n) => n.endsWith(".part") && n.includes("fix-e"))).toEqual([]);
  });
});
