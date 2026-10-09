import { beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ role: "super_admin" as string | null }));
vi.mock("@/lib/shell/me", () => ({
  currentMe: async () => (who.role ? { role: who.role, actorId: "nikki.parker" } : null),
}));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import { keepPrompt } from "@/lib/ai-gateway/prompts";
import { GET } from "./route";

const HASH = "a".repeat(64);
const get = (hash: string) => GET(new Request(`http://localhost/api/prompts/${hash}`), { params: Promise.resolve({ hash }) } as Parameters<typeof GET>[1]);

describe("/api/prompts/[hash] (G-27b)", () => {
  beforeEach(() => {
    who.role = "super_admin";
    keepPrompt(getDb(), { prompt_hash: HASH, task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 1" });
  });

  it("shows a super admin the prompt as sent, as plain text that is never cached", async () => {
    const res = await get(HASH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toMatch(/AI-TASK-001 v3[\s\S]*You draft answers\.[\s\S]*Question 1/);
  });

  it("is not there for anyone else, or for a hash that isn't one", async () => {
    for (const role of ["writer", "viewer", null]) {
      who.role = role;
      const res = await get(HASH);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).not.toMatch(/Question 1/);
    }
    who.role = "super_admin";
    expect((await get("../etc")).status).toBe(404);
    expect((await get("b".repeat(64))).status).toBe(404);
  });
});
