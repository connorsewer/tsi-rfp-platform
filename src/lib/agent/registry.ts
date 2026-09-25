import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AGENT_LANE } from "@/lib/domain/enums";
import { READ_OPS, type AgentIdentity, type Op, type OpContext, type OpKind } from "./ops";
import { correlationPrefix, ensureAgentBudget } from "./spend";
import { STAGE_READ_OPS } from "./stage-ops";
import { ASK_OPS, PROPOSE_OPS, WORK_OPS } from "./write-ops";

/** Every op an agent can call. Nothing on the always-human list is here, in any lane. */
export const OPS: Op[] = [...READ_OPS, ...STAGE_READ_OPS, ...WORK_OPS, ...PROPOSE_OPS, ...ASK_OPS];

export const LANES: readonly OpKind[] = AGENT_LANE;

export function findOp(name: string): Op | undefined {
  return OPS.find((o) => o.name === name);
}

/** The ops this agent may see and call. */
export function opsFor(agent: AgentIdentity): Op[] {
  return OPS.filter((o) => agent.lanes.has(o.kind));
}

/** Validates the arguments, checks the lane and the daily cap, then runs the op. */
export async function runOp(ctx: Omit<OpContext, "correlation_id">, name: string, args: unknown): Promise<unknown> {
  const op = findOp(name);
  if (!op) throw new Error(`No operation named ${name}. Known: ${OPS.map((o) => o.name).join(", ")}.`);
  if (!ctx.agent.lanes.has(op.kind)) throw new Error(`${name} is a ${op.kind} tool, and agent ${ctx.agent.name} may only use: ${[...ctx.agent.lanes].join(", ")}.`);
  const parsed = z.object(op.input).parse(args ?? {});
  const dry = (parsed as { dry_run?: boolean }).dry_run === true;
  if (op.kind === "work" && !dry) ensureAgentBudget(ctx.db, ctx.agent.name, ctx.agent.daily_cap_usd);
  const correlation_id = `${correlationPrefix(ctx.agent.name)}${name}:${randomUUID().slice(0, 8)}`;
  return op.run({ ...ctx, correlation_id }, parsed);
}

/** The local agent: whoever runs the MCP server or CLI on this computer. */
export function localAgent(opts: { write: boolean; env?: Record<string, string | undefined> }): AgentIdentity {
  const env = opts.env ?? process.env;
  const name = (env.RFX_AGENT_NAME ?? "local").replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "local";
  const cap = Number(env.RFX_AGENT_DAILY_USD ?? "2");
  return {
    name,
    actor_id: `agent.${name}`,
    on_behalf_of: env.RFX_AGENT_FOR ?? "nikki.parker",
    lanes: new Set<OpKind>(opts.write ? LANES : ["read"]),
    daily_cap_usd: Number.isFinite(cap) && cap >= 0 ? cap : 2,
  };
}
