import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import type { AiProvider } from "@/lib/domain/enums";
import { accounts, ai_runs, people } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { SpendCeilingError } from "./contracts";
import { allowanceFor, allowancePeriod, ensureSpendAllowed, personResetsAt, personWindowStart, spendByOwner } from "./spend";

// D-182: a personal $20 a week, a viewer's $5, and a quarter of each pool kept for system work.

let db: Db;
const ctx = { rfp_id: null, correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate" as const, model_id: "m", prompt_hash: "h", schema_version: "1" };
const spent = (spend_owner: string, cost_usd: number, provider: AiProvider = "openai", extra: Partial<typeof ai_runs.$inferInsert> = {}) =>
  db
    .insert(ai_runs)
    .values({ ...ctx, provider, tier: null, judge_adapter: null, retrieval_snapshot_id: null, source_reference_ids: [], input_tokens: 0, output_tokens: 0, cost_usd, latency_ms: 0, status: "ok", output: null, error: null, generated_at: "2026-09-29T12:00:00.000Z", spend_owner, ...extra })
    .run();
const as = (owner: string, check: () => Promise<void>) => chargeTo({ owner, via: "button" }, check);
const refusal = async (p: Promise<void>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(SpendCeilingError);
  return err as SpendCeilingError;
};

beforeEach(() => {
  db = openDb(":memory:");
  const add = (name: string, actor_id: string, role: "writer" | "viewer" | "super_admin") => {
    const person = db.insert(people).values({ name }).returning().get();
    db.insert(accounts).values({ person_id: person.person_id, actor_id, role }).run();
  };
  add("Joanna Neal", "joanna.neal", "writer");
  add("Vic Viewer", "vic.viewer", "viewer");
  add("Nikki Parker", "nikki.parker", "super_admin");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-30T15:00:00Z"));
  // A $100 pool keeps the arithmetic plain: people's share is $75.
  vi.stubEnv("OPENAI_SPEND_CEILING_USD", "100");
  vi.stubEnv("ANTHROPIC_SPEND_CEILING_USD", "100");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a super admin's day (D-207)", () => {
  it("counts only today on the team's clock, so yesterday's spend does not stop them", async () => {
    // 15:00 UTC on 30 Sep is 10:00 on the Central clock; the day began at 05:00 UTC.
    spent("nikki.parker", 45, "openai", { generated_at: "2026-09-30T04:00:00.000Z" });
    await expect(as("nikki.parker", () => ensureSpendAllowed("openai", 10, ctx, db))).resolves.toBeUndefined();
    spent("nikki.parker", 45, "openai", { generated_at: "2026-09-30T12:00:00.000Z" });
    const err = await refusal(as("nikki.parker", () => ensureSpendAllowed("openai", 10, ctx, db)));
    expect(err).toMatchObject({ scope: "person", spent_usd: 45, ceiling_usd: 50, period: "day" });
    expect(db.select().from(ai_runs).all().find((r) => r.status === "refused_ceiling")?.error).toMatch(/^nikki\.parker's allowance today/);
  });

  it("starts again at midnight on the team's clock, and a writer's on Monday", () => {
    const now = new Date("2026-09-30T15:00:00Z");
    expect(personWindowStart(null, "day", now)).toBe("2026-09-30T05:00:00.000Z");
    expect(personResetsAt("day", now)).toBe("2026-10-01T05:00:00.000Z");
    // A later stored start (a data pack) still wins over the day's.
    expect(personWindowStart("2026-09-30T13:00:00.000Z", "day", now)).toBe("2026-09-30T13:00:00.000Z");
    expect(personResetsAt("week", now)).toBe("2026-10-05T04:00:00.000Z");
  });
});

describe("a person's week (D-182)", () => {
  it("charges the person an act runs for, and refuses them past $20 with a row that says whose", async () => {
    spent("joanna.neal", 19.5);
    const err = await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", 1, ctx, db)));
    expect(err).toMatchObject({ scope: "person", spent_usd: 19.5, ceiling_usd: 20 });
    const row = db.select().from(ai_runs).all().find((r) => r.status === "refused_ceiling");
    expect(row).toMatchObject({ spend_owner: "joanna.neal", via: "button" });
    // The same call outside any act is system work, and the pool has room.
    await expect(ensureSpendAllowed("openai", 1, ctx, db)).resolves.toBeUndefined();
  });

  it("counts every provider against the one allowance", async () => {
    spent("joanna.neal", 15, "anthropic");
    expect((await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", 6, ctx, db)))).scope).toBe("person");
  });

  it("gives a viewer $5, and a turned-off account nothing", () => {
    expect(allowanceFor(db, "vic.viewer")).toBe(5);
    expect(allowanceFor(db, "joanna.neal")).toBe(20);
    // A super admin's is a day's $50 (D-207); sign-in off, someone with no account is the demo super admin.
    expect(allowanceFor(db, "nikki.parker")).toBe(50);
    expect(allowancePeriod(db, "nikki.parker")).toBe("day");
    expect(allowancePeriod(db, "joanna.neal")).toBe("week");
    expect(allowanceFor(db, "demo.person")).toBe(50);
    db.update(accounts).set({ turned_off_at: "2026-09-29T00:00:00.000Z" }).run();
    expect(allowanceFor(db, "joanna.neal")).toBe(0);
  });

  it("lets a caller name the owner instead of the act's", async () => {
    spent("vic.viewer", 4.5);
    expect((await refusal(ensureSpendAllowed("openai", 1, { ...ctx, spend_owner: "vic.viewer", via: "ask" }, db))).scope).toBe("person");
  });

  it("checks the person's own week first, so a refusal names it when the pool or people's share has run out too", async () => {
    spent("joanna.neal", 19.5);
    spent("system", 80);
    // $99.50 of the $100 pool, and $19.50 of Joanna's $20: her week is what she can act on.
    expect(await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", 1, ctx, db)))).toMatchObject({ scope: "person", spent_usd: 19.5, ceiling_usd: 20 });
    expect(db.select().from(ai_runs).all().find((r) => r.status === "refused_ceiling")?.error).toMatch(/^joanna\.neal's allowance this week/);
    spent("a.one", 55);
    // People have spent $74.50 of their $75 as well.
    expect((await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", 1, ctx, db)))).scope).toBe("person");
  });

  it("is one amount across every provider, never the per-provider amounts added together (D-182)", () => {
    const perUser = policy.spend.per_user_usd as { value: Partial<Record<AiProvider, number>> };
    const proposed = perUser.value;
    // Each pool sized by the sign-ins, Anthropic's too: each person still has $20 a week in all.
    perUser.value = { openai: 20, anthropic: 20 };
    try {
      expect(allowanceFor(db, "joanna.neal")).toBe(20);
      // A super admin's own $50 is one amount too, whichever providers size the pool.
      expect(allowanceFor(db, "nikki.parker")).toBe(50);
    } finally {
      perUser.value = proposed;
    }
  });
});

describe("the pool and people's share (D-182)", () => {
  it("stops work people start at 75% of the pool, and system work runs on to the whole pool", async () => {
    for (const owner of ["a.one", "b.two", "c.three", "d.four"]) spent(owner, 18.5);
    // People have spent $74 of their $75: Joanna, with her own week untouched, is refused for the share.
    const err = await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", 2, ctx, db)));
    expect(err).toMatchObject({ scope: "people", ceiling_usd: 75 });
    // System work runs on after people reach their 75%.
    await expect(ensureSpendAllowed("openai", 2, ctx, db)).resolves.toBeUndefined();
    spent("system", 24);
    // $98 of $100 now: the pool is the hard stop, for system work too.
    expect((await refusal(ensureSpendAllowed("openai", 3, ctx, db))).scope).toBe("pool");
  });

  it("counts an agent toward people's share, with no weekly allowance of its own", async () => {
    spent("agent.helper", 60);
    await expect(as("agent.helper", () => ensureSpendAllowed("openai", 10, ctx, db))).resolves.toBeUndefined();
    expect((await refusal(as("agent.helper", () => ensureSpendAllowed("openai", 16, ctx, db)))).scope).toBe("people");
  });

  it("never counts Jev reads, and refuses an unpriced model at the pool", async () => {
    spent("joanna.neal", 50, "openai", { judge_adapter: "typesafe" });
    await expect(as("joanna.neal", () => ensureSpendAllowed("openai", 1, ctx, db))).resolves.toBeUndefined();
    expect((await refusal(as("joanna.neal", () => ensureSpendAllowed("openai", Number.POSITIVE_INFINITY, ctx, db)))).scope).toBe("pool");
  });

  it("lists each owner's week, refusals and Jev reads left out", () => {
    spent("joanna.neal", 3);
    spent("joanna.neal", 0, "openai", { status: "refused_ceiling" });
    spent("system", 1);
    spent("joanna.neal", 9, "openai", { judge_adapter: "typesafe" });
    expect(spendByOwner(db, "2026-09-28T04:00:00.000Z")).toEqual([
      { owner: "joanna.neal", usd: 3, runs: 1 },
      { owner: "system", usd: 1, runs: 1 },
    ]);
  });
});
