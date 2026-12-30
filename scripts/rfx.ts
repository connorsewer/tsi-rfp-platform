/**
 * `npx tsx scripts/rfx.ts <op> [--name value ...] [--write]`
 *
 * The same ops as the MCP server (src/lib/agent/registry.ts), from a terminal. Prints JSON, so a
 * script or an agent can pipe it into jq. `npx tsx scripts/rfx.ts` alone lists the ops.
 * Read ops run on a read-only database; work and propose ops need --write.
 *
 *   npx tsx scripts/rfx.ts whats_on_my_plate
 *   npx tsx scripts/rfx.ts list_questions --rfp_id <id> --only no_draft
 *   npx tsx scripts/rfx.ts draft_all --rfp_id <id> --dry_run true --write
 *
 * Arrays take JSON: --requirement_ids '["a","b"]'. Env as in scripts/rfx-mcp.ts.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: keys, if any, are already in the environment.
}
import { gateway } from "@/lib/ai-gateway/index";
import { openAppDb } from "@/lib/domain/db";
import { openReadOnly } from "@/lib/agent/open";
import { localAgent, opsFor, runOp, servedOps } from "@/lib/agent/registry";
import { agentActsOn } from "@/lib/agent/switch";

const argv = process.argv.slice(2).filter((a) => a !== "--write");
const write = process.argv.includes("--write");
const [name, ...rest] = argv;
if (!name || name === "--help") {
  // With AGENT_ACTS on, what a key with every lane is served: the act definitions in place of the retired ops (D-189). An op whose switch is off isn't listed (D-192).
  for (const op of agentActsOn() ? servedOps(openReadOnly(), localAgent({ write: true })) : opsFor(localAgent({ write: true }))) console.log(`${op.name.padEnd(20)} ${op.kind.padEnd(8)} ${op.description}`);
  process.exit(0);
}

const args: Record<string, unknown> = {};
for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i]?.replace(/^--/, "");
  const raw = rest[i + 1] ?? "true";
  if (!key) continue;
  args[key] = raw === "true" ? true : raw === "false" ? false : raw === "null" ? null : /^-?\d+$/.test(raw) ? Number(raw) : /^[[{]/.test(raw) ? JSON.parse(raw) : raw;
}

const agent = localAgent({ write });
const db = write ? openAppDb() : openReadOnly();
runOp({ db, gateway, agent }, name, args)
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
    // A background job (draft_all) keeps running while this process lives; say so and wait for it.
    if (result && typeof result === "object" && "job_id" in result) console.error("Job started. It runs while this process runs; Ctrl-C stops it.");
    else process.exit(0);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
