/**
 * `npx tsx scripts/rfx.ts <op> [--name value ...]`
 *
 * The same read-only ops as the MCP server (src/lib/agent/ops.ts), from a terminal. Prints JSON,
 * so a script or an agent can pipe it into jq. `npx tsx scripts/rfx.ts` alone lists the ops.
 *
 *   npx tsx scripts/rfx.ts whats_on_my_plate
 *   npx tsx scripts/rfx.ts list_questions --rfp_id <id> --only no_draft
 *   npx tsx scripts/rfx.ts search_library --query "data retention" --usable_only true
 *
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { OPS, runOp } from "@/lib/agent/ops";
import { openReadOnly } from "@/lib/agent/open";

const [name, ...rest] = process.argv.slice(2);
if (!name || name === "--help") {
  for (const op of OPS) console.log(`${op.name.padEnd(20)} ${op.description}`);
  process.exit(0);
}

const args: Record<string, unknown> = {};
for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i]?.replace(/^--/, "");
  const raw = rest[i + 1] ?? "true";
  if (!key) continue;
  args[key] = raw === "true" ? true : raw === "false" ? false : /^\d+$/.test(raw) ? Number(raw) : raw;
}

try {
  console.log(JSON.stringify(runOp(openReadOnly(), name, args), null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
