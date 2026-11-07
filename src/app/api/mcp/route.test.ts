import { beforeEach, describe, expect, it, vi } from "vitest";

// The route's own wiring: an accepted key is counted by its id, and past the rate it gets a 429
// in the JSON-RPC shape of the 401, before any tool runs. The MCP server itself is stubbed.
const handled = vi.fn(async () => Response.json({ jsonrpc: "2.0", result: {}, id: 1 }));
vi.mock("@/lib/domain/db", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/ai-gateway/index", () => ({ gateway: {} }));
vi.mock("@/lib/agent/mcp-server", () => ({ buildMcpServer: () => ({ connect: async () => {} }) }));
vi.mock("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js", () => ({
  WebStandardStreamableHTTPServerTransport: class {
    handleRequest = handled;
  },
}));
vi.mock("@/lib/agent/keys", () => ({
  agentAccessOn: () => true,
  agentForKey: (_db: unknown, auth: string | null) =>
    auth === "Bearer rfx_a" || auth === "Bearer rfx_b" ? { name: auth.slice(-1), key_id: `key-${auth.slice(-1)}`, actor_id: "agent.x", on_behalf_of: "nikki.parker", lanes: new Set(), daily_cap_usd: 1 } : null,
}));

const { POST } = await import("./route");
const { RATE_LIMITS, counters } = await import("@/lib/shell/request-guard");

const call = (key: string | null) =>
  POST(new Request("http://x/api/mcp", { method: "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "x-real-ip": "10.0.0.9", "content-type": "application/json" }, body: "{}" }));

describe("/api/mcp call rate", () => {
  beforeEach(() => {
    counters.agentCalls.reset("key-a");
    counters.agentCalls.reset("key-b");
    counters.failedAgentKeys.reset("10.0.0.9");
  });

  it("counts wrong keys apart from people's wrong passwords", async () => {
    for (let i = 0; i < RATE_LIMITS.failedAgentKeys.max; i++) expect((await call("rfx_wrong")).status).toBe(401);
    expect((await call("rfx_wrong")).status).toBe(429);
    expect(counters.failedSignInsAddress.blocked("10.0.0.9")).toBe(false);
    expect(counters.failedSignIns.blocked("10.0.0.9")).toBe(false);
  });

  it("answers a live key up to its rate, then refuses with Retry-After and a JSON-RPC error", async () => {
    for (let i = 0; i < RATE_LIMITS.agentCalls.max; i++) expect((await call("rfx_a")).status).toBe(200);
    const r = await call("rfx_a");
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await r.json()).toEqual({ jsonrpc: "2.0", error: { code: -32029, message: "Too many calls with this key. Wait a minute, then try again." }, id: null });
    // Another key from the same address is counted on its own.
    expect((await call("rfx_b")).status).toBe(200);
  });

  it("never counts a wrong key against the call rate: that is the address lockout's job", async () => {
    expect((await call("rfx_wrong")).status).toBe(401);
    expect(counters.agentCalls.blocked("key-a")).toBe(false);
  });
});
