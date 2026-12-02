import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { AGENT_LANE } from "@/lib/domain/enums";
import { extracted_fields, requirements, response_items, sme_questions } from "@/lib/domain/schema";
import { practiceIds } from "@/lib/tour/practice-scope";
import { actOpFor, actOps, agentRole, askPersonOp, KEPT_OPS, PERSON_ONLY_OPS, RETIRED_OPS } from "./acts";
import { READ_OPS, type AgentIdentity, type Op, type OpContext, type OpKind } from "./ops";
import { agentOwner, correlationPrefix, ensureAgentBudget } from "./spend";
import { STAGE_READ_OPS } from "./stage-ops";
import { USAGE_OP } from "./usage-op";
import { SITE_HEALTH_OP } from "./site-health-op";
import { HAND_WORK_OP } from "./hand-work-op";
import { FEEDBACK_OPS } from "./feedback-ops";
import { SHOW_TABLE } from "./table-op";
import { agentActsOn } from "./switch";
import { ASK_OPS, PROPOSE_OPS, WORK_OPS } from "./write-ops";
import { UNDO_CALL_OP } from "./undo-call";

/** Every op an agent can call. Nothing on the always-human list is here, in any lane. */
export const OPS: Op[] = [...READ_OPS, SHOW_TABLE, ...STAGE_READ_OPS, USAGE_OP, SITE_HEALTH_OP, HAND_WORK_OP, ...FEEDBACK_OPS, ...WORK_OPS, UNDO_CALL_OP, ...PROPOSE_OPS, ...ASK_OPS];

export const LANES: readonly OpKind[] = AGENT_LANE;

/** An op whose switch is off is neither listed nor called (D-192). */
const live = (op: Op) => op.when?.() ?? true;

function findOp(name: string): Op | undefined {
  return OPS.find((o) => o.name === name && live(o));
}

/** The ops this agent may see and call, of the surface's own (D-079). */
export function opsFor(agent: AgentIdentity): Op[] {
  return OPS.filter((o) => agent.lanes.has(o.kind) && live(o));
}

/** An op the surface keeps of its own while it serves the definitions: every read, and the few its areas haven't defined yet. */
const kept = (op: Op) => op.kind === "read" || Object.hasOwn(KEPT_OPS, op.name);
/** A kept op as served beside the definitions: ask_person also asks for a confirm act by name. */
const servedAs = (op: Op) => (op.name === "ask_person" ? askPersonOp(op) : op);

/**
 * What the surface serves this agent, the MCP server and the CLI alike. With AGENT_ACTS off, the
 * ops of D-079 exactly. On (D-189), the reads, the ops no definition serves yet, and the act tools
 * for the key's lanes; a key whose person can't change anything gets the reads alone.
 */
export function servedOps(db: Db, agent: AgentIdentity): Op[] {
  if (!agentActsOn()) return opsFor(agent);
  const writes = agentRole(db, agent) !== null;
  return [...opsFor(agent).filter((o) => (writes ? kept(o) : o.kind === "read")).map(servedAs), ...(writes ? actOps(agent.lanes) : [])];
}

/** What a retired op is now. Every act in RETIRED_OPS is one an agent may take (acts.test.ts); an op that did a person's own act is in PERSON_ONLY_OPS. */
function retiredFor(name: string, instead: readonly string[]): string {
  return `${name} is ${instead.join(" or ")} now.`;
}

/**
 * The op a call names, before anything is read: the surface's own, or with AGENT_ACTS on an act
 * tool for the key's lanes. Throws when there is none, or when it sits in a lane the key hasn't.
 */
function opFor(agent: AgentIdentity, name: string): Op {
  if (Object.hasOwn(PERSON_ONLY_OPS, name)) throw new Error(`${name} is not available to agents. ${PERSON_ONLY_OPS[name][agentActsOn() ? "on" : "off"].says}`);
  if (!agentActsOn()) {
    const op = findOp(name);
    if (!op) throw new Error(`No operation named ${name}. Known: ${OPS.filter(live).map((o) => o.name).join(", ")}.`);
    if (!agent.lanes.has(op.kind)) throw new Error(`${name} is a ${op.kind} tool, and agent ${agent.name} may only use: ${[...agent.lanes].join(", ")}.`);
    return op;
  }
  const own = findOp(name);
  if (own && kept(own)) {
    if (!agent.lanes.has(own.kind)) throw new Error(`${name} is a ${own.kind} tool, and agent ${agent.name} may only use: ${[...agent.lanes].join(", ")}.`);
    return servedAs(own);
  }
  const act = actOpFor(name, agent.lanes);
  if (act) return act;
  if (actOpFor(name, new Set(LANES))) throw new Error(`${name} needs the work or propose lane, and agent ${agent.name} may only use: ${[...agent.lanes].join(", ")}.`);
  const instead = RETIRED_OPS[name];
  throw new Error(instead ? retiredFor(name, instead) : `No operation named ${name}. Known: ${[...OPS.filter((o) => live(o) && kept(o)), ...actOps(new Set(LANES))].map((o) => o.name).join(", ")}.`);
}

/** The ids an op may name, and the table that says which RFP each belongs to. */
const OWNED_BY = [
  { key: "requirement_id", table: requirements, id: requirements.requirement_id, rfp: requirements.rfp_id, says: "No question" },
  { key: "requirement_ids", table: requirements, id: requirements.requirement_id, rfp: requirements.rfp_id, says: "No question" },
  { key: "response_item_id", table: response_items, id: response_items.response_item_id, rfp: response_items.rfp_id, says: "No answer" },
  { key: "object_ids", table: response_items, id: response_items.response_item_id, rfp: response_items.rfp_id, says: "No answer" },
  { key: "sme_question_id", table: sme_questions, id: sme_questions.sme_question_id, rfp: sme_questions.rfp_id, says: "No SME question" },
  { key: "extracted_field_id", table: extracted_fields, id: extracted_fields.extracted_field_id, rfp: extracted_fields.rfp_id, says: "No field" },
] as const;

/**
 * D-132. Agents never see a practice RFP: an op that names one, or anything on one, reads as if
 * it weren't there. Null when the arguments name nothing practice.
 */
export function practiceRefusal(db: Db, args: Record<string, unknown>): { error: string } | null {
  const practice = practiceIds(db);
  if (!practice.size) return null;
  // The input an agent names for an act it asks a person to do (ask_person's `input`) is read the same way.
  const named = args.input;
  if (named && typeof named === "object" && !Array.isArray(named)) {
    const inner = practiceRefusal(db, named as Record<string, unknown>);
    if (inner) return inner;
  }
  if (typeof args.rfp_id === "string" && practice.has(args.rfp_id)) return { error: `No RFP ${args.rfp_id}.` };
  for (const o of OWNED_BY) {
    const v = args[o.key];
    const ids = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");
    if (!ids.length) continue;
    const hit = db.select({ id: o.id, rfp: o.rfp }).from(o.table).where(inArray(o.id, ids)).all().find((r) => practice.has(r.rfp));
    if (hit) return { error: `${o.says} ${hit.id}.` };
  }
  return null;
}

/** Checks the lane, validates the arguments, checks the daily cap, then runs the op, charged to the agent (D-182). */
export async function runOp(ctx: Omit<OpContext, "correlation_id">, name: string, args: unknown): Promise<unknown> {
  const op = opFor(ctx.agent, name);
  const parsed = z.object(op.input).parse(args ?? {});
  const refused = practiceRefusal(ctx.db, parsed as Record<string, unknown>);
  if (refused) return refused;
  const dry = (parsed as { dry_run?: boolean }).dry_run === true;
  if (op.kind === "work" && !dry) ensureAgentBudget(ctx.db, ctx.agent.name, ctx.agent.daily_cap_usd);
  const correlation_id = `${correlationPrefix(ctx.agent.name)}${name}:${randomUUID().slice(0, 8)}`;
  // Every event the call writes names the person the key acts for (D-189), and the call (D-568): its
  // events, the background runs it starts and the words it proposes carry the call id, so undo_call finds them.
  return chargeTo({ owner: agentOwner(ctx.agent.name), via: "mcp", for: ctx.agent.on_behalf_of, turn_id: correlation_id }, () => op.run({ ...ctx, correlation_id }, parsed));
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
