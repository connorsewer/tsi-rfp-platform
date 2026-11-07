import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { countError, resetErrorCount } from "@/lib/log/error-count";
import type { OpKind } from "./ops";
import { localAgent, runOp } from "./registry";

// D-428: the read the check after each deploy makes. A super admin's key only.

const gateway = {} as AiGateway;

function seed() {
  const db = openDb(":memory:");
  for (const [name, actor_id, role] of [
    ["Connor Laughlin", "connor", "super_admin"],
    ["Joanna Neal", "joanna.neal", "writer"],
  ] as const) {
    const p = db.insert(S.people).values({ name }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id, role }).run();
  }
  return db;
}

const agentFor = (on_behalf_of: string, lanes: OpKind[] = ["read"]) => ({ ...localAgent({ write: false, env: {} }), on_behalf_of, lanes: new Set<OpKind>(lanes) });

describe("site_health (D-428)", () => {
  beforeEach(() => {
    resetErrorCount();
    // Deep health probes the AI providers: never the network from a test.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("gives a super admin's key the commit, the key's lanes, deep health and the errors marked failing or not", async () => {
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "1c87c75b0000000000000000000000000000abcd");
    countError("queue", "err_ab12cd34");
    countError("crm", null);
    const r = (await runOp({ db: seed(), gateway, agent: agentFor("connor") }, "site_health", {})) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a JSON result read field by field
    expect(r.commit).toBe("1c87c75");
    expect(r.key_lanes).toEqual(["read"]);
    expect(r.health).toHaveProperty("missing_programs");
    expect(r.errors).toMatchObject({ total: 2, failing: 1 });
    expect(r.errors.scopes).toEqual(expect.arrayContaining([{ scope: "queue", n: 1, fails: true }, { scope: "crm", n: 1, fails: false }]));
  });

  it("says when the key could write, so the check can refuse it", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const r = (await runOp({ db: seed(), gateway, agent: agentFor("connor", ["read", "work"]) }, "site_health", {})) as { key_lanes: string[] };
    expect(r.key_lanes).toEqual(["read", "work"]);
  });

  it("refuses a key that is not a super admin's, and it learns nothing", async () => {
    vi.stubEnv("SIGN_IN", "on");
    countError("queue", "err_ab12cd34");
    const r = await runOp({ db: seed(), gateway, agent: agentFor("joanna.neal") }, "site_health", {});
    expect(r).toEqual({ error: expect.stringContaining("super admin") });
  });
});
