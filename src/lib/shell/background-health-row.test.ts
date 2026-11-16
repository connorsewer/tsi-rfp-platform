import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { backgroundRunFailed, backgroundRunWorked } from "./background-health";

// The stored row, byte for byte, for each shape the timers record: a worked run, a failure with an Error, with words,
// with no words (undefined, null), a long error, and a worked run soon after another (not rewritten).
const db = openDb(":memory:");
const at = (m: number) => new Date(Date.UTC(2026, 10, 8, 4, m));
const row = () => JSON.stringify(db.select().from(settings).where(eq(settings.key, "background_health")).get()?.value ?? null);

const STEPS: [string, () => void, string][] = [
  ["queue fails",
    () => backgroundRunFailed(db, "job_queue", new Error("database is locked"), at(0)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:00:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:00:00.000Z\",\"failures\":1,\"last_error\":\"database is locked\"}}"],
  ["queue fails again",
    () => backgroundRunFailed(db, "job_queue", new Error("database is locked"), at(1)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:01:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:00:00.000Z\",\"failures\":2,\"last_error\":\"database is locked\"}}"],
  ["queue works",
    () => backgroundRunWorked(db, "job_queue", at(2)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:02:00.000Z\",\"last_ok_at\":\"2026-11-08T04:02:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null}}"],
  ["queue works soon after",
    () => backgroundRunWorked(db, "job_queue", at(5)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:02:00.000Z\",\"last_ok_at\":\"2026-11-08T04:02:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null}}"],
  ["queue works much later",
    () => backgroundRunWorked(db, "job_queue", at(20)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null}}"],
  ["crm fails with words",
    () => backgroundRunFailed(db, "crm_sync", "INVALID_TOKEN", at(21)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:21:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:21:00.000Z\",\"failures\":1,\"last_error\":\"INVALID_TOKEN\"}}"],
  ["crm works",
    () => backgroundRunWorked(db, "crm_sync", at(22)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null}}"],
  ["reworded fails with no words",
    () => backgroundRunFailed(db, "reworded", undefined, at(23)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null}}"],
  ["sweep fails with null",
    () => backgroundRunFailed(db, "library_sweep", null, at(24)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null},\"library_sweep\":{\"last_run_at\":\"2026-11-08T04:24:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:24:00.000Z\",\"failures\":1,\"last_error\":null}}"],
  ["chain broken",
    () => backgroundRunFailed(db, "event_chain", "Event 12: hash mismatch", at(25)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null},\"library_sweep\":{\"last_run_at\":\"2026-11-08T04:24:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:24:00.000Z\",\"failures\":1,\"last_error\":null},\"event_chain\":{\"last_run_at\":\"2026-11-08T04:25:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:25:00.000Z\",\"failures\":1,\"last_error\":\"Event 12: hash mismatch\"}}"],
  ["portal fails with list",
    () => backgroundRunFailed(db, "portal_watch", "SAM.gov: 401; SEAO: changed", at(26)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null},\"library_sweep\":{\"last_run_at\":\"2026-11-08T04:24:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:24:00.000Z\",\"failures\":1,\"last_error\":null},\"event_chain\":{\"last_run_at\":\"2026-11-08T04:25:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:25:00.000Z\",\"failures\":1,\"last_error\":\"Event 12: hash mismatch\"},\"portal_watch\":{\"last_run_at\":\"2026-11-08T04:26:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:26:00.000Z\",\"failures\":1,\"last_error\":\"SAM.gov: 401; SEAO: changed\"}}"],
  ["backup fails with long error",
    () => backgroundRunFailed(db, "backup", new Error("x".repeat(600)), at(27)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null},\"library_sweep\":{\"last_run_at\":\"2026-11-08T04:24:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:24:00.000Z\",\"failures\":1,\"last_error\":null},\"event_chain\":{\"last_run_at\":\"2026-11-08T04:25:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:25:00.000Z\",\"failures\":1,\"last_error\":\"Event 12: hash mismatch\"},\"portal_watch\":{\"last_run_at\":\"2026-11-08T04:26:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:26:00.000Z\",\"failures\":1,\"last_error\":\"SAM.gov: 401; SEAO: changed\"},\"backup\":{\"last_run_at\":\"2026-11-08T04:27:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:27:00.000Z\",\"failures\":1,\"last_error\":\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\"}}"],
  ["backup works",
    () => backgroundRunWorked(db, "backup", at(28)),
    "{\"job_queue\":{\"last_run_at\":\"2026-11-08T04:20:00.000Z\",\"last_ok_at\":\"2026-11-08T04:20:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"crm_sync\":{\"last_run_at\":\"2026-11-08T04:22:00.000Z\",\"last_ok_at\":\"2026-11-08T04:22:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null},\"reworded\":{\"last_run_at\":\"2026-11-08T04:23:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:23:00.000Z\",\"failures\":1,\"last_error\":null},\"library_sweep\":{\"last_run_at\":\"2026-11-08T04:24:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:24:00.000Z\",\"failures\":1,\"last_error\":null},\"event_chain\":{\"last_run_at\":\"2026-11-08T04:25:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:25:00.000Z\",\"failures\":1,\"last_error\":\"Event 12: hash mismatch\"},\"portal_watch\":{\"last_run_at\":\"2026-11-08T04:26:00.000Z\",\"last_ok_at\":null,\"failing_since\":\"2026-11-08T04:26:00.000Z\",\"failures\":1,\"last_error\":\"SAM.gov: 401; SEAO: changed\"},\"backup\":{\"last_run_at\":\"2026-11-08T04:28:00.000Z\",\"last_ok_at\":\"2026-11-08T04:28:00.000Z\",\"failing_since\":null,\"failures\":0,\"last_error\":null}}"],
];

describe("the background health row", () => {
  it("is stored as it was for every shape a timer records", () => {
    for (const [name, run, expected] of STEPS) {
      run();
      expect(row(), name).toBe(expected);
    }
  });

  it("stores no error words for a failure with none", () => {
    const fresh = openDb(":memory:");
    backgroundRunFailed(fresh, "reworded", undefined, at(0));
    backgroundRunFailed(fresh, "library_sweep", "", at(0));
    const value = fresh.select().from(settings).where(eq(settings.key, "background_health")).get()?.value as Record<string, { last_error: string | null; failures: number }>;
    expect(value.reworded).toMatchObject({ last_error: null, failures: 1 });
    expect(value.library_sweep).toMatchObject({ last_error: null, failures: 1 });
  });

  it("takes no error on a run that worked", () => {
    // @ts-expect-error A run that worked has no error to give.
    backgroundRunWorked(openDb(":memory:"), "backup", new Error("x"), at(0));
  });
});
