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

  it("stores the type the actor id gives, whatever the caller passed: an agent is an integration (D-447, D-189)", () => {
    const db = openDb(":memory:");
    const write = (actor_id: string) => recordEvent(db, { correlation_id: "c1", event_type: "rfp.created", actor_id, rfp_id: null }).actor_type;
    expect(write("agent.bid-assistant")).toBe("integration");
    expect(write("crm.sync")).toBe("integration");
    expect(write("nikki.parker")).toBe("user");
    expect(write("former.0d26f028")).toBe("user");
    expect(write("Connor Laughlin")).toBe("user");
    expect(write("agentsmith")).toBe("system");
    expect(write("jobs.ticker")).toBe("system");
    // A caller's word that disagrees is a bug: under test it fails, live it is logged and the rule's word stored.
    expect(() => recordEvent(db, { correlation_id: "c1", event_type: "rfp.created", actor_type: "user", actor_id: "agent.bid-assistant", rfp_id: null })).toThrow(/Actor type mismatch/);
    expect(() => recordEvent(db, { correlation_id: "c1", event_type: "rfp.created", actor_type: "system", actor_id: "nikki.parker", rfp_id: null })).toThrow(/Actor type mismatch/);
  });

  // src and scripts both: a script opens the same database. Aliased references (`schema.workflow_events`) and raw SQL count too.
  const code = () => [...sources(join(process.cwd(), "src")), ...sources(join(process.cwd(), "scripts"))].filter((file) => !/\.test\.tsx?$/.test(file));
  const at = (file: string) => relative(process.cwd(), file);
  const INSERTS = [/\binsert\(\s*(?:[\w$]+\.)?workflow_events\s*\)/, /\binsert\s+into\s+["`]?workflow_events\b/i];
  const CHANGES = [/\b(?:update|delete)\(\s*(?:[\w$]+\.)?workflow_events\s*\)/, /\b(?:update|delete\s+from)\s+["`]?workflow_events\b/i];

  it("is the only place that inserts a workflow event", () => {
    const offenders = code()
      .filter((file) => at(file) !== join("src", "lib", "domain", "events.ts"))
      .filter((file) => INSERTS.some((re) => re.test(readFileSync(file, "utf8"))))
      .map(at);
    expect(offenders).toEqual([]);
  });

  it("changes a written event only inside a declared change, or to fill the chain's hashes", () => {
    const offenders = code()
      .filter((file) => at(file) !== join("src", "lib", "domain", "event-chain.ts"))
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        return CHANGES.some((re) => re.test(text)) && !/\bdeclaredChange\(/.test(text);
      })
      .map(at);
    expect(offenders).toEqual([]);
  });
});
