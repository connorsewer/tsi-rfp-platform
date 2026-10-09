import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { TEAM_QUEUE } from "./actor";
import { recordBackgroundRun, stalledTasks } from "./background-health";

describe("background task health (D-162)", () => {
  it("asks the keeper only after a task keeps failing, in words, and clears on the next run that works", () => {
    const db = openDb(":memory:");
    const at = (m: number) => new Date(Date.UTC(2026, 9, 1, 14, m));
    recordBackgroundRun(db, "crm_sync", false, new Error("INVALID_TOKEN from https://www.zohoapis.com: status code 401"), at(0));
    recordBackgroundRun(db, "crm_sync", false, new Error("INVALID_TOKEN"), at(5));
    expect(stalledTasks(db)).toEqual([]);
    recordBackgroundRun(db, "crm_sync", false, new Error("request failed with status code 401"), at(10));
    const [t] = stalledTasks(db);
    expect(t).toMatchObject({ task: "crm_sync", failures: 3, failing_since: at(0).toISOString(), href: "/settings/crm" });
    expect(t.reason).not.toMatch(/401|zohoapis/);
    expect(openActs(db, TEAM_QUEUE).find((a) => a.kind === "background_stalled")).toMatchObject({ title: "Fix the CRM sync, which keeps failing", href: "/settings/crm" });

    recordBackgroundRun(db, "crm_sync", true, null, at(15));
    expect(stalledTasks(db)).toEqual([]);
    expect(openActs(db, TEAM_QUEUE).some((a) => a.kind === "background_stalled")).toBe(false);
  });

  it("counts one failed morning of the portal watch", () => {
    const db = openDb(":memory:");
    recordBackgroundRun(db, "portal_watch", false, "SEAO: the page changed");
    expect(stalledTasks(db)).toEqual([expect.objectContaining({ task: "portal_watch", reason: "SEAO: the page changed" })]);
  });

  it("hears of a failing queue, routines, refresh or reworded check that used to only log (G-14c)", () => {
    const db = openDb(":memory:");
    const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 14, 0, s * 15));
    for (let i = 0; i < 4; i++) recordBackgroundRun(db, "job_queue", false, new Error("database is locked"), at(i));
    expect(stalledTasks(db, at(4))).toEqual([]);
    recordBackgroundRun(db, "job_queue", false, new Error("database is locked"), at(4));
    expect(stalledTasks(db, at(5))).toEqual([expect.objectContaining({ task: "job_queue", label: "Background queue", failures: 5 })]);
    for (const task of ["agent_routines", "embeddings", "reworded"] as const) for (let i = 0; i < 5; i++) recordBackgroundRun(db, task, false, new Error("x"), at(i));
    expect(stalledTasks(db, at(5)).map((t) => t.task)).toEqual(["agent_routines", "embeddings", "job_queue", "reworded"]);
  });

  it("doesn't rewrite a healthy frequent timer's row on every tick", () => {
    const db = openDb(":memory:");
    const t0 = new Date("2026-10-01T14:00:00.000Z");
    recordBackgroundRun(db, "job_queue", true, null, t0);
    const stamp = () => db.select().from(S.settings).where(eq(S.settings.key, "background_health")).get()?.updated_at;
    const first = stamp();
    recordBackgroundRun(db, "job_queue", true, null, new Date(t0.getTime() + 15_000));
    expect(stamp()).toBe(first);
    recordBackgroundRun(db, "job_queue", true, null, new Date(t0.getTime() + 11 * 60_000));
    expect(stamp()).not.toBe(first);
  });

  it("tells the keeper when more than five model calls failed in the last hour", () => {
    const db = openDb(":memory:");
    const now = new Date("2026-10-09T12:00:00.000Z");
    const run = (minsAgo: number, status: "error" | "ok") =>
      db.insert(S.ai_runs).values({ correlation_id: "c", task_id: "t", task_version: "1", schema_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", status, generated_at: new Date(now.getTime() - minsAgo * 60_000).toISOString() }).run();
    for (let i = 0; i < 5; i++) run(10 + i, "error");
    run(90, "error");
    run(5, "ok");
    expect(stalledTasks(db, now)).toEqual([]);
    run(1, "error");
    // A minute later, past the cache, the sixth failure in the hour counts.
    const later = new Date(now.getTime() + 61_000);
    expect(stalledTasks(db, later)).toEqual([expect.objectContaining({ task: "model_errors", failures: 6, href: "/settings/system#models" })]);
  });
});
