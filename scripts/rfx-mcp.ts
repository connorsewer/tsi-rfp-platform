/**
 * `npx tsx scripts/rfx-mcp.ts [--write]`
 *
 * The TSI RFX MCP server over stdio. An MCP client on the same computer (Claude Desktop, Claude
 * Code) starts it as a local process; it opens no port and is never reachable from outside.
 * It serves the ops in src/lib/agent/registry.ts.
 *
 * Without --write it only reads: SQLite opens with query_only on. With --write the agent also
 * gets the work lane (drafting, checks, Ask the library; spends inside RFX_AGENT_DAILY_USD, $2 by
 * default), the propose lane (edits that write a new version) and the ask lane (requests in Today). No tool approves, decides,
 * dispatches or submits: those stay with a person in the app.
 *
 * Claude Code: `claude mcp add rfx -- npx tsx scripts/rfx-mcp.ts --write` from the repo folder.
 * Env: DATABASE_PATH (default ./data/rfp.sqlite), RFX_AGENT_NAME (default local, recorded as
 * agent.<name>), RFX_AGENT_FOR (the person it works for, default nikki.parker), RFX_AGENT_DAILY_USD.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: keys, if any, are already in the environment.
}
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { gateway } from "@/lib/ai-gateway/index";
import { openAppDb } from "@/lib/domain/db";
import { buildMcpServer } from "@/lib/agent/mcp-server";
import { openReadOnly } from "@/lib/agent/open";
import { localAgent } from "@/lib/agent/registry";

// stdout carries the protocol; anything else goes to stderr.
console.log = console.error;

const write = process.argv.includes("--write") || process.env.RFX_AGENT_WRITE === "1";
const agent = localAgent({ write });
const db = write ? openAppDb() : openReadOnly();

void buildMcpServer({ db, gateway, agent }).connect(new StdioServerTransport());
