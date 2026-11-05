import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordBackgroundRun } from "./background-health";
import { deepHealth, diskByArea } from "./deep-health";

const NOW = new Date("2026-10-09T12:00:00.000Z");
// The container's own disk can be full (a cloud allowance reads as 0 free), so the tests bring their own.
const disk = () => ({ free_mb: 600, total_mb: 1000, used_pct: 40 });
// Walking a real folder is its own test below.
const areas = () => ({ library: 12.5, database: 3 });
const answers = vi.fn(async () => new Response(null, { status: 401 }));
const down = vi.fn(async () => {
  throw new Error("ENOTFOUND");
});

describe("deepHealth", () => {
  it("reports the queue, failing timers, backup age, disk and providers", async () => {
    const db = openDb(":memory:");
    db.insert(S.jobs).values([
      { kind: "draft", correlation_id: "c1", status: "queued", created_at: "2026-10-09T11:00:00.000Z" },
      { kind: "draft", correlation_id: "c2", status: "running", heartbeat_at: "2026-10-09T11:59:30.000Z" },
    ]).run();
    db.insert(S.settings).values({ key: "backup_last", value: { last: { at: "2026-10-08T08:00:00.000Z", key: "k", bytes: 1, kept: 1 } } }).run();
    const r = await deepHealth(db, { now: NOW, env: { OPENAI_API_KEY: "x", BUCKET: "b", ENDPOINT: "e", ACCESS_KEY_ID: "a", SECRET_ACCESS_KEY: "s" }, probe: answers as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    expect(r.ok).toBe(true);
    expect(r.queue).toEqual({ queued: 1, running: 1, oldest_queued_at: "2026-10-09T11:00:00.000Z", oldest_heartbeat_at: "2026-10-09T11:59:30.000Z" });
    expect(r.backup).toEqual({ on: true, last_at: "2026-10-08T08:00:00.000Z", age_hours: 28 });
    expect(r.providers.openai).toMatchObject({ key: true, reachable: true });
    expect(r.providers.typesafe).toMatchObject({ key: false });
    expect(r.disk).toEqual({ free_mb: 600, total_mb: 1000, used_pct: 40 });
    expect(r.disk_by_area).toEqual({ library: 12.5, database: 3 });
    // Nothing secret travels: the env's values never appear.
    expect(JSON.stringify(r)).not.toMatch(/"s"|"a"|SECRET/);
  });

  it("names a program the app starts that this machine lacks, and is not ok while one is missing (D-386)", async () => {
    const db = openDb(":memory:");
    const r = await deepHealth(db, { now: NOW, env: {}, probe: answers as unknown as typeof fetch, dataDir: process.cwd(), disk, areas, programs: () => ["unzip"] });
    expect(r.missing_programs).toEqual(["unzip"]);
    expect(r.ok).toBe(false);
  });

  it("counts requirements holding more than one gate, before the one-gate index ships", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I" }).returning().get();
    const req = (t: string) => db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: t, normalized_requirement: t, category: "insurance", mandatory_level: "mandatory" }).returning().get().requirement_id;
    const [a, b] = [req("a"), req("b")];
    const gate = (requirement_id: string) => ({ rfp_id: rfp.rfp_id, requirement_id, gate_category: "insurance", system_classification: "unresolved" as const, system_rationale: "r", confidence: 0 });
    db.insert(S.requirement_gates).values([gate(a), gate(a), gate(b)]).run();
    const r = await deepHealth(db, { now: NOW, env: {}, probe: answers as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    expect(r.requirements_with_two_gates).toBe(1);
  });

  it("is not ok while a timer keeps failing or a keyed provider can't be reached", async () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 5; i++) recordBackgroundRun(db, "job_queue", false, new Error("database is locked for jane@buyer.gov"), NOW);
    const r = await deepHealth(db, { now: NOW, env: { OPENAI_API_KEY: "x" }, probe: down as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    expect(r.ok).toBe(false);
    expect(r.background.stalled).toEqual([expect.objectContaining({ task: "job_queue", failures: 5 })]);
    expect(r.providers.openai).toMatchObject({ key: true, reachable: false });
    // A task's last error goes through the log's redaction before it leaves.
    expect(r.background.tasks.job_queue.last_error).toContain("database is locked");
    expect(JSON.stringify(r)).not.toContain("jane@buyer.gov");
  });

  it("asks each provider at most once a minute", async () => {
    const db = openDb(":memory:");
    const probe = vi.fn(async () => new Response(null, { status: 401 }));
    await deepHealth(db, { now: NOW, env: {}, probe: probe as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    await deepHealth(db, { now: new Date(NOW.getTime() + 30_000), env: {}, probe: probe as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    expect(probe).toHaveBeenCalledTimes(2);
    await deepHealth(db, { now: new Date(NOW.getTime() + 61_000), env: {}, probe: probe as unknown as typeof fetch, dataDir: process.cwd(), disk, areas });
    expect(probe).toHaveBeenCalledTimes(4);
  });
});

describe("diskByArea", () => {
  it("adds up each folder under data, the database with its journal, and loose files, largest first", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "areas-"));
    try {
      const write = (rel: string, mb: number) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), Buffer.alloc(mb * 1_048_576));
      };
      write("library/a.png", 2);
      write("packages/r1/i1/RFP.pdf", 3);
      write("packages/r2/i2/Addendum.pdf", 1);
      write("rfp.sqlite", 1);
      write("rfp.sqlite-wal", 1);
      write("notes.txt", 0);
      expect(diskByArea(dir)).toEqual({ packages: 4, library: 2, database: 2, other: 0 });
      expect(diskByArea(path.join(dir, "missing"))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
