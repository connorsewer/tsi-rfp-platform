import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The ghost next move: the person's own next act on the RFP they are on, or on Today across their RFPs, never cached.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: vi.fn(() => db) };
});

import { NEXT_MOVE } from "@/lib/ask/next-move";
import { getDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { GET } from "./route";

const db = getDb();
// Past package acquisition with nobody accountable: its one act is to name a deal owner.
const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections Services", issuer_name: "Harbor County", solicitation_number: "26-26", lifecycle_state: "drafting" }).returning().get();

const get = (query: Record<string, string>) => GET(new NextRequest(`http://app.local/api/ask/next?${new URLSearchParams(query)}`));

describe("GET /api/ask/next", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("SITE_PASSWORD", "");
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.mocked(getDb).mockClear();
  });

  it("answers the RFP page's next move in the app's own sentence, never cached", async () => {
    const res = await get({ rfp: rfp.rfp_id, on: `/rfps/${rfp.rfp_id}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, next: NEXT_MOVE.assign_owner, act: null });
  });

  it("answers the page's own next act beside it, only for the page the person is on (D3)", async () => {
    vi.stubEnv("ASK_ACTS", "on");
    expect(await (await get({ rfp: rfp.rfp_id, on: `/rfps/${rfp.rfp_id}/qa` })).json()).toEqual({ ok: true, next: NEXT_MOVE.assign_owner, act: "Suggest questions to ask the buyer" });
    expect(await (await get({ rfp: rfp.rfp_id })).json()).toMatchObject({ act: null });
    expect(await (await get({ page: "today", on: `/rfps/${rfp.rfp_id}/qa` })).json()).toMatchObject({ act: null });
  });

  it("on Today names the RFP the act is on, and on any other page off an RFP says nothing", async () => {
    expect(await (await get({ page: "today" })).json()).toMatchObject({ next: "Who could own Harbor County RFP 26-26?", act: null });
    expect(await (await get({})).json()).toEqual({ ok: true, next: null, act: null });
    expect(await (await get({ page: "library" })).json()).toEqual({ ok: true, next: null, act: null });
  });

  it("says nothing for an RFP the person has no act on", async () => {
    expect(await (await get({ rfp: "00000000-0000-4000-8000-000000000000" })).json()).toEqual({ ok: true, next: null, act: null });
  });

  it("answers Ask off before anything is read, and refuses a signed-out person", async () => {
    vi.stubEnv("ASK", "");
    expect((await get({ rfp: rfp.rfp_id })).status).toBe(404);
    expect(getDb).not.toHaveBeenCalled();
    vi.stubEnv("ASK", "on");
    vi.stubEnv("SIGN_IN", "on");
    expect((await get({ rfp: rfp.rfp_id })).status).toBe(401);
  });
});
