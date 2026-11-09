import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";

// The proxy's own wiring for wrong passwords (D-388): a signed-in session is never stopped by them.
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/shell/missing", () => ({ askedPath: () => null, missingRecord: () => false }));
vi.mock("@/lib/auth/accounts", () => ({
  sessionPerson: (_db: unknown, token: string | undefined) => (token === "good" ? { actorId: "neil.x", personId: "p1", role: "writer" } : null),
}));

const { default: proxy } = await import("./proxy");
const { RATE_LIMITS, counters, signInMissed } = await import("@/lib/shell/request-guard");

const office = "203.0.113.9";
const get = (path: string, session?: string) =>
  proxy(new NextRequest(`http://x${path}`, { headers: { "x-real-ip": office, accept: "text/html", ...(session ? { cookie: `rfx_session=${session}` } : {}) } }));

describe("proxy and wrong passwords, sign-in on", () => {
  beforeEach(() => {
    vi.stubEnv("SIGN_IN", "on");
    for (let i = 0; i < RATE_LIMITS.failedSignInsAddress.max; i++) signInMissed(office, { person: `guess${i}@example.com` });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    counters.failedSignInsAddress.reset(office);
    for (let i = 0; i < RATE_LIMITS.failedSignInsAddress.max; i++) counters.failedSignIns.reset(`${office}|person:${createHash("sha256").update(`guess${i}@example.com`).digest("hex")}`);
  });

  it("lets a signed-in session through from an address past the count", async () => {
    expect((await get("/today", "good")).status).not.toBe(429);
  });

  it("sends a request with no session to the sign-in page, which says how long to wait", async () => {
    const r = await get("/today");
    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toContain("/sign-in");
    expect((await get("/sign-in")).status).not.toBe(429);
  });

  it("leaves the agent endpoint to its own count", async () => {
    expect((await get("/api/mcp")).status).not.toBe(429);
  });
});

describe("proxy with the site password (sign-in off)", () => {
  beforeEach(() => {
    vi.stubEnv("SIGN_IN", "off");
    for (let i = 0; i < RATE_LIMITS.failedSignIns.max; i++) signInMissed(office, { shared: "site" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    counters.failedSignIns.reset(`${office}|shared:site`);
    counters.failedSignInsAddress.reset(office);
  });

  it("makes the address wait after too many wrong site passwords, and says for how long", async () => {
    const r = await get("/today");
    expect(r.status).toBe(429);
    expect(await r.text()).toBe("Too many wrong passwords. Try again in 15 minutes.");
  });

  it("never stops the agent endpoint for them", async () => {
    expect((await get("/api/mcp")).status).not.toBe(429);
  });
});
