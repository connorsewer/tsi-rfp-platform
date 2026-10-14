import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// R2 touch: a tray chip's preview, for anyone signed in while Ask is on, never cached.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { NOT_FOUND } from "@/lib/ask/items";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { GET } from "./route";

const db = getDb();
const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
const task = db.insert(S.tasks).values({ rfp_id: rfp.rfp_id, task_type: "gates", title: "Gates review", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-14T00:00:00.000Z" }).returning().get();

const get = (query: Record<string, string>) => GET(new NextRequest(`http://app.local/api/ask/item?${new URLSearchParams(query)}`));

describe("GET /api/ask/item", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
  });

  it("previews a pinned record, never cached", async () => {
    const res = await get({ kind: "task", id: task.task_id, rfp_id: rfp.rfp_id });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, preview: { found: true, label: "Gates review", page: "Harbor · Plan & assign" } });
  });

  it("reads a record on another RFP as one that isn't there", async () => {
    const res = await get({ kind: "task", id: task.task_id, rfp_id: "00000000-0000-4000-8000-000000000000" });
    expect(await res.json()).toEqual({ ok: true, preview: { found: false, says: NOT_FOUND } });
  });

  it("refuses a request that names no record, Ask switched off and anyone signed out", async () => {
    expect((await get({ kind: "page", id: task.task_id })).status).toBe(400);
    expect((await get({ kind: "task" })).status).toBe(400);
    vi.stubEnv("ASK", "");
    expect((await get({ kind: "task", id: task.task_id, rfp_id: rfp.rfp_id })).status).toBe(404);
    vi.stubEnv("ASK", "on");
    vi.stubEnv("SIGN_IN", "on");
    expect((await get({ kind: "task", id: task.task_id, rfp_id: rfp.rfp_id })).status).toBe(401);
  });
});
