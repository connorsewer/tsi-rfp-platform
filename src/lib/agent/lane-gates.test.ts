import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { AgentIdentity, OpKind } from "./ops";
import { definitions } from "@/lib/actions/registry";
import { actOps } from "./acts";
import { KEPT_OPS } from "./acts";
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
    // An op behind a switch (show_table, D-192) is held to the gate with its switch on.
    for (const [key, value] of [["ASK", "on"], ["CSP", "enforce"], ["ASK_BLOCKS", "on"]]) vi.stubEnv(key, value);
    // With AGENT_ACTS off, every op the surface serves; on (D-189), the ones it keeps beside the act tools, undo_call among them (D-568).
    const held = new Set<string>();
    for (const mode of ["off", "on"]) {
      vi.stubEnv("AGENT_ACTS", mode);
      for (const op of OPS.filter((o) => (o.when?.() ?? true) && (mode === "off" || o.kind === "read" || Object.hasOwn(KEPT_OPS, o.name)))) {
        const others = LANES.filter((l) => l !== op.kind);
        await expect(runOp({ db, gateway, agent: agent(others) }, op.name, {}), op.name).rejects.toThrow(`${op.name} is a ${op.kind} tool`);
        held.add(op.name);
      }
    }
    expect(OPS.map((o) => o.name).filter((n) => !held.has(n))).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("refuses a tool that doesn't exist", async () => {
    await expect(runOp({ db, gateway, agent: agent([...LANES]) }, "run_sql", {})).rejects.toThrow("No operation named run_sql");
  });
});

describe("agent lane gate, serving the definitions (D-189)", () => {
  beforeEach(() => vi.stubEnv("AGENT_ACTS", "on"));
  afterEach(() => vi.unstubAllEnvs());
  const acts = actOps(new Set(LANES)).map((o) => o.name);

  it("refuses every act a key's lanes give no door, before it reads anything", async () => {
    for (const lanes of [[], ["read"], ["ask"], ["read", "ask"], ["work"], ["read", "work", "ask"]] as OpKind[][]) {
      const served = new Set(actOps(new Set(lanes)).map((o) => o.name));
      for (const name of acts.filter((n) => !served.has(n))) {
        await expect(runOp({ db, gateway, agent: agent(lanes) }, name, {}), `${name} with ${lanes.join("+")}`).rejects.toThrow(`${name} needs the work or propose lane`);
      }
    }
  });

  it("serves a key without the propose lane only what can be taken back, and never a card", () => {
    const byName = new Map(definitions().map((d) => [d.name, d] as const));
    expect(actOps(new Set(["read", "ask"]))).toEqual([]);
    for (const op of actOps(new Set(["read", "work", "ask"]))) {
      expect(op.kind, op.name).toBe("work");
      expect([byName.get(op.name)?.class, byName.get(op.name)?.undo], op.name).toEqual(["do", "reversed"]);
    }
  });
});
