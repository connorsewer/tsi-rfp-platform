import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { agentAccessOn, agentForKey } from "@/lib/agent/keys";
import { buildMcpServer } from "@/lib/agent/mcp-server";
import { agentCallRefusal, clientAddress, counters } from "@/lib/shell/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * D-079. The hosted MCP endpoint (Streamable HTTP, stateless: each POST is its own exchange).
 * Answers only while AGENT_ACCESS is "on", and only to a live agent key from Settings › Agents,
 * sent as `Authorization: Bearer rfx_…`. Wrong keys count toward the same lockout as wrong
 * passwords. A live key is held to a call rate (`RATE_LIMITS.agentCalls`, D-125) on top of its
 * daily model cap. The key's lanes decide which tools the agent sees.
 */
export async function POST(request: Request): Promise<Response> {
  if (!agentAccessOn()) return new Response("Not found.", { status: 404 });
  const address = clientAddress(request.headers);
  if (counters.failedSignIns.blocked(address)) {
    return new Response("Too many wrong keys. Wait a few minutes, then try again.", { status: 429, headers: { "Retry-After": String(counters.failedSignIns.retryAfter(address)) } });
  }
  const db = getDb();
  const agent = agentForKey(db, request.headers.get("authorization"));
  if (!agent) {
    counters.failedSignIns.hit(address);
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "An agent key from Settings › Agents is required, and it must be live." }, id: null },
      { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="TSI RFX agents"' } },
    );
  }
  // A live key doesn't clear the count: a leaked key mustn't buy more guesses at the site password.
  const limited = agentCallRefusal(agent.key_id ?? agent.name);
  if (limited) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32029, message: limited.message }, id: null },
      { status: 429, headers: { "Retry-After": String(limited.retryAfter ?? 60) } },
    );
  }
  const server = buildMcpServer({ db, gateway, agent });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

const notAllowed = () => new Response("Use POST.", { status: 405, headers: { Allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
