import { afterEach, describe, expect, it } from "vitest";
import { setSpendWindowStart } from "@/lib/ai-gateway/settings";
import { openDb } from "@/lib/domain/db";
import { ai_runs, rfp_opportunities } from "@/lib/domain/schema";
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
  if (saved === undefined) delete process.env.OPENAI_SPEND_CEILING_USD;
  else process.env.OPENAI_SPEND_CEILING_USD = saved;
});

describe("settingsView", () => {
  it("counts spend in the gateway's window, per provider and per RFP, and never writes the window", async () => {
    process.env.OPENAI_SPEND_CEILING_USD = "1";
    const db = openDb(":memory:");
    const sgi = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "I" }).returning().get();
    db.insert(ai_runs).values([run(sgi.rfp_id, 0.5, "2026-09-01T00:00:00.000Z"), run(sgi.rfp_id, 0.21, "2026-09-20T00:00:00.000Z"), run(null, 0.1, "2026-09-21T00:00:00.000Z", "anthropic")]).run();

    const all = await settingsView(db);
    expect(all.window_start).toBeNull();
    const openai = all.spend.find((s) => s.provider === "openai");
    expect(openai).toMatchObject({ ceiling_usd: 1, ceiling_source: "env", reached: false });
    expect(openai?.spent_usd).toBeCloseTo(0.71);
    expect(all.total_usd).toBeCloseTo(0.81);
    expect(all.by_rfp).toHaveLength(1);
    expect(all.by_rfp[0]).toMatchObject({ rfp_name: "SGI", runs: 2 });

    await setSpendWindowStart("2026-09-10T00:00:00.000Z", db);
    const since = await settingsView(db);
    expect(since.spend.find((s) => s.provider === "openai")?.spent_usd).toBeCloseTo(0.21);

    process.env.OPENAI_SPEND_CEILING_USD = "0.2";
    expect((await settingsView(db)).spend.find((s) => s.provider === "openai")?.reached).toBe(true);
  });
});
