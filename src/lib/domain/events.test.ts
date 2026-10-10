import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { recordEvent, recordEvents } from "./events";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("recordEvent", () => {
  it("writes the row and returns it as written", () => {
    const db = openDb(":memory:");
    const row = recordEvent(db, { correlation_id: "c1", event_type: "rfp.created", actor_type: "user", actor_id: "nikki.parker", rfp_id: null });
    expect(row.sequence).toBe(1);
    expect(row.event_id).toMatch(/[0-9a-f-]{36}/);
    expect(row.metadata).toEqual({});
  });

  it("keeps how the person acted in the metadata, beside what the act recorded", () => {
    const db = openDb(":memory:");
    const row = recordEvent(db, { correlation_id: "turn-1", event_type: "requirement.owner_assigned", actor_type: "user", actor_id: "nikki.parker", metadata: { owner_id: "p1" }, via: "ask" });
    expect(row.metadata).toEqual({ owner_id: "p1", via: "ask" });
    const [a, b] = recordEvents(db, [
      { correlation_id: "turn-1", event_type: "task.added", actor_type: "user", actor_id: "nikki.parker", via: "ask" },
      { correlation_id: "turn-1", event_type: "task.added", actor_type: "user", actor_id: "nikki.parker" },
    ]);
    expect([a.sequence, b.sequence]).toEqual([2, 3]);
    expect([a.metadata, b.metadata]).toEqual([{ via: "ask" }, {}]);
    expect(recordEvents(db, [])).toEqual([]);
  });

  it("records an outside agent as an integration whoever writes its event, and changes no other actor (D-189, H6)", () => {
    const db = openDb(":memory:");
    const write = (actor_type: "user" | "system" | "integration", actor_id: string) => recordEvent(db, { correlation_id: "c1", event_type: "rfp.created", actor_type, actor_id, rfp_id: null }).actor_type;
    expect(write("user", "agent.bid-assistant")).toBe("integration");
    expect(write("system", "agent.bid-assistant")).toBe("integration");
    expect(write("user", "nikki.parker")).toBe("user");
    expect(write("user", "agentsmith")).toBe("user");
    expect(write("system", "jobs.ticker")).toBe("system");
    expect(write("integration", "zoho")).toBe("integration");
  });

  it("is the only place that inserts a workflow event", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .filter((file) => relative(src, file) !== join("lib", "domain", "events.ts"))
      .filter((file) => /insert\(\s*workflow_events\s*\)/.test(readFileSync(file, "utf8")))
      .map((file) => relative(src, file));
    expect(offenders).toEqual([]);
  });
});
