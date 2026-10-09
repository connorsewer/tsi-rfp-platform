/**
 * G-14b. Errors to an error tracker, off until ERROR_TRACKER_DSN is set. Speaks Sentry's envelope
 * protocol over one fetch, the way lib/backup/s3.ts speaks S3: no SDK, nothing in next.config, and
 * any Sentry-compatible service (Sentry, GlitchTip) takes it. Fed only by log.error, so whatever
 * reaches the tracker has already passed the logger's redaction (lib/log/logger.ts).
 *
 * Server only in effect: the DSN is never in the browser bundle, so a page's errors come in
 * through /api/client-error and are logged, and so reported, from there.
 */

export interface Dsn {
  /** The envelope endpoint. */
  url: string;
  /** The DSN's public key, which goes in the auth header. */
  key: string;
}

/** https://<key>@<host>/<project> → the envelope URL and key. Null for anything else. */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\/+|\/+$/g, "");
    // https only, but for a tracker on the same machine: errors carry paths and messages.
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
    if (!u.username || !/^\d+$/.test(project.split("/").at(-1) ?? "") || !(u.protocol === "https:" || (u.protocol === "http:" && local))) return null;
    const prefix = project.split("/").slice(0, -1).join("/");
    const id = project.split("/").at(-1);
    return { url: `${u.protocol}//${u.host}${prefix ? `/${prefix}` : ""}/api/${id}/envelope/`, key: u.username };
  } catch {
    return null;
  }
}

const hex32 = () => {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

interface FlatError {
  name?: string;
  message?: string;
  stack?: string;
  digest?: string;
}

/** One tracker event from a log line already scrubbed by the logger. */
export function eventFor(scope: string, message: string, fields: Record<string, unknown>, env: Record<string, string | undefined> = process.env, now = new Date()) {
  const { err, ...extra } = fields as { err?: FlatError } & Record<string, unknown>;
  const ref = typeof extra.ref === "string" ? extra.ref : err?.digest;
  return {
    event_id: hex32(),
    timestamp: now.getTime() / 1000,
    level: "error",
    platform: "node",
    logger: scope,
    environment: env.RAILWAY_ENVIRONMENT_NAME || env.NODE_ENV || "development",
    ...(env.RAILWAY_GIT_COMMIT_SHA ? { release: env.RAILWAY_GIT_COMMIT_SHA.slice(0, 12) } : {}),
    // Grouped by where and what, never by the varying parts of a message.
    fingerprint: [scope, message, err?.name ?? "none"],
    message: { formatted: message },
    ...(err && typeof err === "object"
      ? { exception: { values: [{ type: err.name ?? "Error", value: err.message ?? message, ...(err.stack ? { stacktrace: { frames: frames(err.stack) } } : {}) }] } }
      : {}),
    tags: { scope, ...(ref ? { ref } : {}) },
    extra,
  };
}

/** A stack's lines as frames, innermost last as the tracker expects. */
function frames(stack: string) {
  return stack
    .split("\n")
    .slice(1)
    .map((l) => l.trim().replace(/^at\s+/, ""))
    .filter(Boolean)
    .map((l) => {
      const m = /^(.*?)\s*\(?([^()]+?):(\d+):(\d+)\)?$/.exec(l);
      return m ? { function: m[1] || "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]) } : { function: l };
    })
    .reverse();
}

/** At most this many events a minute leave the process: a loop that fails can't flood the tracker. */
export const PER_MINUTE = 30;
/** Pages' errors get their own slice of that, so a stuck page never crowds out the server's own. */
export const CLIENT_PER_MINUTE = 10;
let minute = { start: 0, sent: 0, client: 0 };

/** Sends one event. Never throws and never waits long: a tracker that's down costs nothing. */
export async function report(scope: string, message: string, fields: Record<string, unknown>, env: Record<string, string | undefined> = process.env, send: typeof fetch = fetch): Promise<boolean> {
  const dsn = parseDsn(env.ERROR_TRACKER_DSN);
  if (!dsn) return false;
  const now = Date.now();
  if (now - minute.start > 60_000) minute = { start: now, sent: 0, client: 0 };
  const client = scope === "client";
  if (minute.sent >= PER_MINUTE || (client && minute.client >= CLIENT_PER_MINUTE)) return false;
  minute.sent += 1;
  if (client) minute.client += 1;
  try {
    const event = eventFor(scope, message, fields, env);
    const body = `${JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}`;
    const res = await send(dsn.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=rfx/1.0` },
      body,
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** For tests: start the per-minute count again. */
export function resetTrackerWindow() {
  minute = { start: 0, sent: 0, client: 0 };
}
