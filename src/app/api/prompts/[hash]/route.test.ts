import { beforeEach, describe, expect, it, vi } from "vitest";

// The real gate (superAdmin in me.ts), driven by the request's cookies and headers.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/auth/accounts", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/accounts")>()),
  sessionPerson: (_db: unknown, token: string | undefined) => (token ? { personId: `p-${token}`, actorId: `a-${token}`, name: token, email: null, role: token } : null),
}));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { keepPrompt } from "@/lib/ai-gateway/prompts";
import { adminToken } from "@/lib/shell/admin-gate";
import { GET } from "./route";

const HASH = "a".repeat(64);
const reads = () => getDb().select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "prompt.read")).all();
const get = (hash: string) => GET(new Request(`http://localhost/api/prompts/${hash}`), { params: Promise.resolve({ hash }) } as Parameters<typeof GET>[1]);

async function notThere(hash = HASH) {
  const res = await get(hash);
  expect(res.status).toBe(404);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.text()).not.toMatch(/Question 1/);
}

describe("/api/prompts/[hash] (G-27b)", () => {
  beforeEach(() => {
    jar.cookies = { rfx_session: "super_admin" };
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("SITE_PASSWORD", "");
    keepPrompt(getDb(), { prompt_hash: HASH, task_id: "AI-TASK-001", task_version: "3", system: "You draft answers.", user: "Question 1" });
  });

  it("shows a super admin the prompt as sent, as plain text that is never cached", async () => {
    const res = await get(HASH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toMatch(/AI-TASK-001 v3[\s\S]*You draft answers\.[\s\S]*Question 1/);
    const [read] = reads().filter((e) => e.actor_id === "a-super_admin");
    expect(read).toMatchObject({ rfp_id: null, related_object_type: "ai_prompt", related_object_id: HASH, metadata: { task_id: "AI-TASK-001", task_version: "3" } });
    expect(JSON.stringify(read)).not.toMatch(/Question 1|You draft answers/);
  });

  it("is not there for anyone else, or for a hash that isn't one, and records no read", async () => {
    const before = reads().length;
    for (const role of ["writer", "viewer"]) {
      jar.cookies = { rfx_session: role };
      await notThere();
    }
    jar.cookies = {};
    await notThere();
    jar.cookies = { rfx_session: "super_admin" };
    await notThere("../etc");
    await notThere("b".repeat(64));
    expect(reads()).toHaveLength(before);
  });

  it("with sign-in off, wants the admin unlock, as every super-admin edit does", async () => {
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("ADMIN_PASSWORD", "hunter2");
    jar.cookies = {};
    await notThere();
    jar.cookies = { rfx_admin: adminToken("hunter2") };
    expect((await get(HASH)).status).toBe(200);
  });
});
