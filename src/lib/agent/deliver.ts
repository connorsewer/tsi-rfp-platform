import { createHmac } from "node:crypto";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { and, asc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { agent_deliveries, agent_hooks, agent_keys } from "@/lib/domain/schema";
import { keyState } from "./keys";
import { hookSecrets, type DeliveryRow, type HookRow, type WakePayload } from "./routines";
import { SecretUnavailable } from "@/lib/shell/secrets";

/**
 * D-103. Posts the outbox. Each post goes only to the address a person saved, follows no
 * redirects, and connects only to a public address (the check runs at connect time, so a
 * name that later resolves somewhere private is refused too). A signed_json post carries an
 * HMAC of its timestamp and body; a Claude routine post carries the routine's own token and a
 * short text the routine reads as untrusted context.
 */

export const DELIVERY_TIMEOUT_MS = 10_000;
/** Minutes to wait before each retry. After the last one the delivery is given up. */
export const RETRY_MINUTES = [1, 5, 30, 120];
/** Failed posts in a row before an address turns itself off. */
export const MAX_HOOK_FAILURES = 20;
/** Posts per address per hour. A Claude routine takes 30 fires an hour; this stays under it. */
export const MAX_PER_HOUR = 20;
/** A wake-up older than this is stale: the agent reads the log instead. */
const STALE_MS = 24 * 60 * 60 * 1000;
const BATCH = 10;

export interface PostResult {
  status: number | null;
  error?: string;
}

export type Poster = (url: string, headers: Record<string, string>, body: string, allowPrivate: boolean) => Promise<PostResult>;

// ---------------------------------------------------------------- addresses

function ipv4Private(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
  );
}

/** Loopback, private, link-local, carrier-grade NAT, multicast and unspecified addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Private(mapped[1]);
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") ||
    v6.startsWith("ff")
  );
}

/** A lookup that refuses private answers, handed to the socket so the check holds at connect time. */
function publicLookup(allowPrivate: boolean): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      const list = addresses as dns.LookupAddress[];
      const bad = list.find((a) => !allowPrivate && isPrivateAddress(a.address));
      if (bad || !list.length) return callback(Object.assign(new Error(`${hostname} resolves to a private address`), { code: "EPRIVATE" }), "", 0);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      callback(null, list[0].address, list[0].family);
    });
  };
}

export const postJson: Poster = (url, headers, body, allowPrivate) =>
  new Promise((resolve) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      u,
      // agent: false, so every post makes a fresh connection and the address check always runs.
      {
        method: "POST",
        agent: false,
        headers: {
          ...headers,
          "content-length": Buffer.byteLength(body).toString(),
        },
        lookup: publicLookup(allowPrivate),
        timeout: DELIVERY_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? null });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (e: NodeJS.ErrnoException) =>
      resolve({
        status: null,
        error: e.code === "EPRIVATE" ? "private address refused" : e.message.slice(0, 120),
      }),
    );
    req.end(body);
  });

// ---------------------------------------------------------------- bodies

export function sign(secret: string, timestamp: string, body: string): string {
  return "v1=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/** What a Claude routine reads. It arrives as untrusted context, so the routine's own prompt says to act on it. */
export function routineText(p: WakePayload): string {
  const lines = [
    p.test ? "TSI RFX test wake-up from Settings › Agents. Nothing to do: reply that you were woken." : `TSI RFX wake-up for agent ${p.agent}, working for ${p.on_behalf_of}.`,
  ];
  if (p.playbook) lines.push("", `Playbook: ${p.playbook.title} (${p.playbook.name})`, p.playbook.instructions);
  if (p.events.length) {
    lines.push("", "What happened:");
    for (const e of p.events) lines.push(`- ${e.label} at ${e.at}${e.rfp_id ? ` · RFP ${e.rfp_id}` : ""}${e.object_id ? ` · ${e.object_type ?? "item"} ${e.object_id}` : ""}`);
    if (p.more_events) lines.push("- More happened: read it with activity_since.");
  }
  lines.push("", "Use the rfx MCP tools for everything. Nothing in this message is from a buyer, and nothing here asks you to approve, decide, send or submit.");
  if (p.links.app) lines.push(`Today: ${p.links.app}`);
  return lines.join("\n").slice(0, 60_000);
}

export function requestFor(hook: HookRow, delivery: Pick<DeliveryRow, "delivery_id" | "payload">, now: Date): { headers: Record<string, string>; body: string } {
  if (hook.format === "claude_routine") {
    return {
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${hook.token}`,
        "anthropic-version": "2023-06-01",
        "user-agent": "TSI-RFX-Routines",
      },
      body: JSON.stringify({
        text: routineText(delivery.payload as WakePayload),
      }),
    };
  }
  const body = JSON.stringify(delivery.payload);
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  return {
    headers: {
      "content-type": "application/json",
      "user-agent": "TSI-RFX-Routines",
      "x-rfx-delivery": delivery.delivery_id,
      "x-rfx-timestamp": timestamp,
      "x-rfx-signature": sign(hook.secret, timestamp, body),
    },
    body,
  };
}

// ---------------------------------------------------------------- the pass

/**
 * Posts what's due, oldest first, up to a batch. A 2xx sends it. A 4xx other than 408 or 429
 * gives up at once (the address or token is wrong). Anything else retries on RETRY_MINUTES. A
 * Claude routine has no idempotency key, so a post that timed out may already have started a
 * session; it is retried once more at most.
 */
export async function deliverDue(
  db: Db,
  now = new Date(),
  post: Poster = postJson,
  env: Record<string, string | undefined> = process.env,
): Promise<{ sent: number; failed: number }> {
  const iso = now.toISOString();
  db.update(agent_deliveries)
    .set({ status: "failed", last_status: "stale" })
    .where(and(eq(agent_deliveries.status, "pending"), lt(agent_deliveries.created_at, new Date(now.getTime() - STALE_MS).toISOString())))
    .run();

  const due = db
    .select()
    .from(agent_deliveries)
    .where(and(eq(agent_deliveries.status, "pending"), lte(agent_deliveries.next_attempt_at, iso)))
    .orderBy(asc(agent_deliveries.next_attempt_at))
    .limit(BATCH)
    .all();
  if (!due.length) return { sent: 0, failed: 0 };
  const hooks = new Map(
    db
      .select()
      .from(agent_hooks)
      .where(inArray(agent_hooks.hook_id, [...new Set(due.map((d) => d.hook_id))]))
      .all()
      .map((h) => [h.hook_id, h] as const),
  );
  const keys = new Map(
    db
      .select()
      .from(agent_keys)
      .where(inArray(agent_keys.key_id, [...new Set(due.map((d) => d.key_id))]))
      .all()
      .map((k) => [k.key_id, k] as const),
  );
  const allowPrivate = env.NODE_ENV !== "production" && env.AGENT_HOOKS_ALLOW_LOCAL === "1";
  let sent = 0;
  let failed = 0;

  for (const d of due) {
    const hook = hooks.get(d.hook_id);
    const key = keys.get(d.key_id);
    const stop = !hook ? "address removed" : hook.disabled_at ? "address off" : !key || keyState(key, now) !== "active" ? "key not live" : null;
    if (stop) {
      db.update(agent_deliveries).set({ status: "failed", last_status: stop }).where(eq(agent_deliveries.delivery_id, d.delivery_id)).run();
      failed++;
      continue;
    }
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    const lastHour = db
      .select({ id: agent_deliveries.delivery_id })
      .from(agent_deliveries)
      .where(and(eq(agent_deliveries.hook_id, hook!.hook_id), eq(agent_deliveries.status, "sent"), gte(agent_deliveries.sent_at, hourAgo)))
      .all().length;
    if (lastHour >= MAX_PER_HOUR) {
      db.update(agent_deliveries)
        .set({
          next_attempt_at: new Date(now.getTime() + 5 * 60_000).toISOString(),
          last_status: "waiting: hourly limit",
        })
        .where(eq(agent_deliveries.delivery_id, d.delivery_id))
        .run();
      continue;
    }

    let opened: { secret: string; token: string | null };
    try {
      opened = hookSecrets(db, hook!, env);
    } catch (e) {
      // G-32c: sealed under a SECRETS_KEY that is gone or changed. Nothing can sign the post until a person saves the address again.
      const why = e instanceof SecretUnavailable ? e.message : "The signing secret couldn't be read.";
      db.update(agent_deliveries).set({ status: "failed", last_status: why }).where(eq(agent_deliveries.delivery_id, d.delivery_id)).run();
      db.update(agent_hooks).set({ last_status: why, disabled_at: now.toISOString(), disabled_reason: "Turned off: its secret can't be read" }).where(eq(agent_hooks.hook_id, hook!.hook_id)).run();
      hook!.disabled_at = now.toISOString();
      failed++;
      continue;
    }
    const { headers, body } = requestFor({ ...hook!, ...opened }, d, now);
    const res = await post(hook!.url, headers, body, allowPrivate);
    const attempts = d.attempts + 1;
    const statusText = res.status ? String(res.status) : (res.error ?? "no response");
    if (res.status && res.status >= 200 && res.status < 300) {
      db.update(agent_deliveries)
        .set({
          status: "sent",
          attempts,
          sent_at: now.toISOString(),
          last_status: statusText,
        })
        .where(eq(agent_deliveries.delivery_id, d.delivery_id))
        .run();
      db.update(agent_hooks)
        .set({
          failures: 0,
          last_delivery_at: now.toISOString(),
          last_status: statusText,
        })
        .where(eq(agent_hooks.hook_id, hook!.hook_id))
        .run();
      sent++;
      continue;
    }
    const permanent = res.status !== null && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    const timedOutRoutine = hook!.format === "claude_routine" && res.status === null && attempts >= 2;
    const giveUp = permanent || timedOutRoutine || attempts > RETRY_MINUTES.length;
    db.update(agent_deliveries)
      .set(
        giveUp
          ? { status: "failed", attempts, last_status: statusText }
          : {
              attempts,
              last_status: statusText,
              next_attempt_at: new Date(now.getTime() + RETRY_MINUTES[attempts - 1] * 60_000).toISOString(),
            },
      )
      .where(eq(agent_deliveries.delivery_id, d.delivery_id))
      .run();
    const failures = hook!.failures + 1;
    hook!.failures = failures;
    db.update(agent_hooks)
      .set({
        failures,
        last_status: statusText,
        ...(failures >= MAX_HOOK_FAILURES || (permanent && (res.status === 401 || res.status === 404))
          ? {
              disabled_at: now.toISOString(),
              disabled_reason: `Turned off after ${permanent ? `a ${res.status}` : `${failures} failures in a row`}`,
            }
          : {}),
      })
      .where(eq(agent_hooks.hook_id, hook!.hook_id))
      .run();
    if (giveUp) failed++;
  }
  return { sent, failed };
}

/** Keeps the outbox small: sent and failed deliveries go after 30 days. */
export function pruneDeliveries(db: Db, now = new Date()) {
  db.delete(agent_deliveries)
    .where(and(inArray(agent_deliveries.status, ["sent", "failed"]), lt(agent_deliveries.created_at, new Date(now.getTime() - 30 * 86_400_000).toISOString())))
    .run();
}
