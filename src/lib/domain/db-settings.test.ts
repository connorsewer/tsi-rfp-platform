import { describe, expect, it } from "vitest";
import { rawClient } from "@/lib/retrieve/fts";
import { openDb } from "./db";

describe("database connection settings", () => {
  it("waits on a lock, syncs at WAL's normal level, and has the event indexes", () => {
    const sqlite = rawClient(openDb(":memory:"));
    expect(sqlite.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(sqlite.pragma("synchronous", { simple: true })).toBe(1);
    const names = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["workflow_events_type_object_idx", "workflow_events_actor_idx", "workflow_events_intake_idx", "workflow_events_correlation_idx", "ai_runs_prompt_idx", "verification_ledger_item_idx", "jobs_rfp_kind_idx"]));
  });
});
