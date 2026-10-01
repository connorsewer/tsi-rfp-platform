import { describe, expect, it } from "vitest";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { AgentIdentity, OpKind } from "./ops";
import { LANES, OPS, opsFor, runOp } from "./registry";

/**
 * D-157. Every agent tool, hosted or local, passes one gate: runOp checks the key's lanes before
 * an op reads its arguments or touches the database. This holds every op in the registry to it,
 * so a new op can't skip the check.
 */
const agent = (lanes: OpKind[]): AgentIdentity => ({ name: "probe", actor_id: "agent.probe", on_behalf_of: "nikki.parker", lanes: new Set(lanes), daily_cap_usd: 0 });
// The gate refuses before either is used; any use would throw here.
const db = new Proxy({}, { get: () => { throw new Error("touched the database"); } }) as unknown as Db;
const gateway = {} as AiGateway;

describe("agent lane gate", () => {
  it("puts every op in a known lane, under a unique name", () => {
    expect(OPS.filter((o) => !LANES.includes(o.kind)).map((o) => o.name)).toEqual([]);
    expect(new Set(OPS.map((o) => o.name)).size).toBe(OPS.length);
  });

  it("shows a key with no lanes no tools", () => {
    expect(opsFor(agent([]))).toEqual([]);
  });

  it("refuses every op outside the key's lanes before it runs", async () => {
    for (const op of OPS) {
      const others = LANES.filter((l) => l !== op.kind);
      await expect(runOp({ db, gateway, agent: agent(others) }, op.name, {}), op.name).rejects.toThrow(`${op.name} is a ${op.kind} tool`);
    }
  });

  it("refuses a tool that doesn't exist", async () => {
    await expect(runOp({ db, gateway, agent: agent([...LANES]) }, "run_sql", {})).rejects.toThrow("No operation named run_sql");
  });
});
