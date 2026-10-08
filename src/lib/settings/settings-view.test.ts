import { afterEach, describe, expect, it, vi } from "vitest";
import { setSpendWindowStart } from "@/lib/ai-gateway/settings";
import { openDb } from "@/lib/domain/db";
import { accounts, ai_runs, people, rfp_opportunities } from "@/lib/domain/schema";
import { settingsView } from "./settings-view";

const run = (rfp_id: string | null, cost_usd: number, generated_at: string, provider: "openai" | "anthropic" = "openai") => ({
  rfp_id,
  correlation_id: "c",
  task_id: "t",
  task_version: "1",
  kind: "generate" as const,
  provider,
  model_id: "m",
  prompt_hash: "h",
  schema_version: "1",
  cost_usd,
  status: "ok" as const,
  generated_at,
});

const saved = process.env.OPENAI_SPEND_CEILING_USD;
afterEach(() => {
  vi.useRealTimers();
  if (saved === undefined) delete process.env.OPENAI_SPEND_CEILING_USD;
  else process.env.OPENAI_SPEND_CEILING_USD = saved;
});

describe("settingsView", () => {
  it("counts spend in the gateway's weekly window, per provider and per RFP, and never writes the window", async () => {
    process.env.OPENAI_SPEND_CEILING_USD = "1";
    // D-158: a Tuesday, so the week counts from Monday 21 Sep, 00:00 in New York (04:00 UTC).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-22T12:00:00Z"));
    const db = openDb(":memory:");
    const sgi = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "I" }).returning().get();
    db.insert(ai_runs)
      .values([
        run(sgi.rfp_id, 0.5, "2026-09-14T00:00:00.000Z"),
        run(sgi.rfp_id, 0.3, "2026-09-21T08:00:00.000Z"),
        run(sgi.rfp_id, 0.21, "2026-09-21T12:00:00.000Z"),
        run(null, 0.1, "2026-09-22T00:00:00.000Z", "anthropic"),
      ])
      .run();

    const all = await settingsView(db);
    expect(all.window_start).toBe("2026-09-21T04:00:00.000Z");
    const openai = all.spend.find((s) => s.provider === "openai");
    expect(openai).toMatchObject({ ceiling_usd: 1, ceiling_source: "env", reached: false });
    expect(openai?.spent_usd).toBeCloseTo(0.51);
    expect(all.total_usd).toBeCloseTo(1.11);
    expect(all.by_rfp).toHaveLength(1);
    expect(all.by_rfp[0]).toMatchObject({ rfp_name: "SGI", runs: 3 });

    // A data pack packed later in the week restarts the count from then.
    await setSpendWindowStart("2026-09-21T10:00:00.000Z", db);
    const since = await settingsView(db);
    expect(since.window_start).toBe("2026-09-21T10:00:00.000Z");
    expect(since.spend.find((s) => s.provider === "openai")?.spent_usd).toBeCloseTo(0.21);

    process.env.OPENAI_SPEND_CEILING_USD = "0.2";
    expect((await settingsView(db)).spend.find((s) => s.provider === "openai")?.reached).toBe(true);
  });

  it("shows each person's week against their allowance, then agents and system work (D-182)", async () => {
    process.env.OPENAI_SPEND_CEILING_USD = "100";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-22T12:00:00Z"));
    const db = openDb(":memory:");
    for (const [name, actor_id, role] of [["Joanna Neal", "joanna.neal", "writer"], ["Vic Viewer", "vic.viewer", "viewer"]] as const) {
      const p = db.insert(people).values({ name }).returning().get();
      db.insert(accounts).values({ person_id: p.person_id, actor_id, role }).run();
    }
    db.insert(ai_runs)
      .values([
        { ...run(null, 20, "2026-09-22T08:00:00.000Z"), spend_owner: "joanna.neal" },
        { ...run(null, 1.5, "2026-09-22T08:00:00.000Z"), spend_owner: "agent.helper" },
        { ...run(null, 3, "2026-09-22T08:00:00.000Z"), spend_owner: "system" },
      ])
      .run();
    const view = await settingsView(db);
    expect(view.by_owner.map((o) => [o.name, o.kind, o.usd, o.allowance_usd, o.reached])).toEqual([
      ["Joanna Neal", "person", 20, 20, true],
      ["Vic Viewer", "person", 0, 5, false],
      ["helper", "agent", 1.5, null, false],
      ["System work", "system", 3, null, false],
    ]);
    expect(view.spend.find((s) => s.provider === "openai")).toMatchObject({ people_usd: 21.5, people_limit_usd: 75 });
  });
});
