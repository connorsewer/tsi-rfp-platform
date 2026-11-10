/**
 * D-428. The check after each deploy, read only.
 *
 *   SIGNET_HEALTH_KEY=rfx_… npx tsx scripts/after-deploy.ts --commit <sha> [--minutes 30] [--wait 30]
 *   SIGNET_HEALTH_KEY=rfx_… npx tsx scripts/after-deploy.ts --build <build id>
 *
 * 1. Waits (up to --wait minutes) until /api/health answers 200 and site_health names the commit or build.
 * 2. Reads site_health at once, again after --minutes, and the sign-in page.
 * 3. Prints "Passed" or "Failed" with one plain line per failure, and "Seen, not failing" for errors that
 *    start outside Signet (the CRM, the mail service, the backup target).
 *
 * It never writes. The key comes only from SIGNET_HEALTH_KEY, is never printed and never saved. Before any
 * other call it checks that every tool the key is served is read-only and that site_health says the key's
 * lanes are "read" alone; otherwise it stops. Its calls are GETs and the MCP calls of a read: on live, the
 * only thing that moves is the key's own last-used time and call count (D-388), as for any agent read.
 * SIGNET_URL picks the site (default: the live one). Exit 0 passed, 1 failed, 2 could not check.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isTheMerge, judge, report, withoutKey, writeRefusal, type SiteHealth } from "@/lib/shell/after-deploy";

const KEY = process.env.SIGNET_HEALTH_KEY?.trim();
const BASE = (process.env.SIGNET_URL ?? "https://tsi-rfp-platform-production.up.railway.app").replace(/\/$/, "");

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const commit = arg("commit");
const build = arg("build");
const minutes = Number(arg("minutes") ?? "30");
const waitMinutes = Number(arg("wait") ?? "30");

const say = (text: string) => process.stdout.write(`${withoutKey(text, KEY)}\n`);
function stop(text: string, code = 2): never {
  say(text);
  process.exit(code);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (!KEY) stop("The check takes the key only from SIGNET_HEALTH_KEY. Set it to a super admin's read-only key from Settings › Agents.");
if (!commit && !build) stop("Say which deploy to check: --commit <sha> or --build <build id>.");
if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) stop("--commit takes at least the first 7 characters of the commit.");
if (!Number.isFinite(minutes) || minutes < 0 || !Number.isFinite(waitMinutes) || waitMinutes < 0) stop("--minutes and --wait take a number of minutes.");

/** A GET's status, tried twice; 0 when the site did not answer. */
async function status(path: string): Promise<number> {
  for (let i = 0; ; i++) {
    try {
      return (await fetch(`${BASE}${path}`, { method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20_000) })).status;
    } catch {
      if (i) return 0;
    }
  }
}

/** One MCP exchange: connect, then one read. A fresh client each time, so a restart in between costs nothing. */
async function withClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "signet-after-deploy", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${KEY}` } } });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

async function siteHealth(c: Client): Promise<SiteHealth> {
  const r = await c.callTool({ name: "site_health", arguments: {} });
  const text = (r.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
  if (r.isError) throw new Error(text);
  const body = JSON.parse(text) as SiteHealth | { error: string };
  if ("error" in body) throw new Error(body.error);
  return body;
}

/** The read-only proof, then a read. Called for every read, so a key changed in between is caught too. */
async function readOnce(): Promise<SiteHealth> {
  return withClient(async (c) => {
    const { tools } = await c.listTools();
    const before = writeRefusal(tools, null);
    if (before) stop(before);
    const h = await siteHealth(c);
    const lanes = writeRefusal(tools, h.key_lanes);
    if (lanes) stop(lanes);
    return h;
  });
}

async function main() {
  const want = { commit, build };
  const giveUp = Date.now() + waitMinutes * 60_000;
  let first: SiteHealth | null = null;
  let lastSeen = "";
  for (;;) {
    if ((await status("/api/health")) === 200) {
      try {
        const h = await readOnce();
        if (isTheMerge(h, want)) {
          first = h;
          break;
        }
        lastSeen = `the site still runs ${h.commit ?? h.build}`;
      } catch (err) {
        // A refused key stops at once: asking again would count toward the wrong-key lockout.
        if ((err as { code?: unknown }).code === 401) stop("The site refused the key. Check that SIGNET_HEALTH_KEY is a live key from Settings › Agents.");
        lastSeen = err instanceof Error ? err.message : String(err);
      }
    } else lastSeen = "the site did not answer";
    if (Date.now() > giveUp) stop(`Commit ${commit ?? build} did not start within ${waitMinutes} minutes: ${lastSeen}. Failed.`, 1);
    await sleep(30_000);
  }
  if (minutes > 0) await sleep(minutes * 60_000);
  const last = await readOnce();
  const v = judge(first, last, await status("/sign-in"));
  say(report(last, minutes, v));
  process.exit(v.passed ? 0 : 1);
}

main().catch((err) => stop(`The check could not finish: ${err instanceof Error ? err.message : String(err)}`));
