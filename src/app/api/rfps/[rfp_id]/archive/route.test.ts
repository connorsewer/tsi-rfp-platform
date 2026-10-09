import { beforeEach, describe, expect, it, vi } from "vitest";

// The real gate (superAdmin in me.ts), driven by the request's cookies.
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
import { adminToken } from "@/lib/shell/admin-gate";
import { GET } from "./route";

const rfp = () => getDb().insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor County" }).returning().get();
const get = (rfp_id: string) => GET(new Request(`http://localhost/api/rfps/${rfp_id}/archive`), { params: Promise.resolve({ rfp_id }) } as Parameters<typeof GET>[1]);
const downloads = (rfp_id: string) => getDb().select().from(S.workflow_events).where(eq(S.workflow_events.rfp_id, rfp_id)).all().filter((e) => e.event_type === "rfp.exported");

describe("/api/rfps/[rfp_id]/archive (G-11c)", () => {
  beforeEach(() => {
    jar.cookies = { rfx_session: "super_admin" };
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.stubEnv("SITE_PASSWORD", "");
  });

  it("gives a super admin the zip, never cached, and puts the download on the RFP's history", async () => {
    const r = rfp();
    const res = await get(r.rfp_id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="harbor-county-archive-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(downloads(r.rfp_id)).toMatchObject([{ actor_id: "a-super_admin", metadata: { rows: 1, files: 0, ai_outputs: 0 } }]);
  });

  it("is not there for anyone else, or for an RFP that isn't", async () => {
    const r = rfp();
    for (const cookies of [{ rfx_session: "writer" }, { rfx_session: "viewer" }, {}] as Array<Record<string, string>>) {
      jar.cookies = cookies;
      expect((await get(r.rfp_id)).status).toBe(404);
    }
    jar.cookies = { rfx_session: "super_admin" };
    expect((await get("nope")).status).toBe(404);
    expect(downloads(r.rfp_id)).toEqual([]);
  });

  it("with sign-in off, wants the admin unlock, as Delete does", async () => {
    const r = rfp();
    vi.stubEnv("SIGN_IN", "");
    vi.stubEnv("ADMIN_PASSWORD", "hunter2");
    jar.cookies = {};
    expect((await get(r.rfp_id)).status).toBe(404);
    jar.cookies = { rfx_admin: adminToken("hunter2") };
    expect((await get(r.rfp_id)).status).toBe(200);
  });
});
