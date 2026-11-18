/**
 * One structured log line per event, in place of bare console calls. On the live site each
 * line is JSON (time, level, scope, message, fields) so Railway's log search can filter on any of
 * them; on a laptop it stays a readable "[scope] message" line. Every string that leaves here goes
 * through redact(): agent keys, hook secrets, provider keys, session cookies and email addresses
 * never reach the log, whatever a caller passes.
 *
 * Plain console underneath, so it works in the proxy, server code and the browser alike.
 */

import { countError } from "./error-count";
import { report } from "./tracker";

export type Level = "info" | "warn" | "error";
export type Fields = Record<string, unknown>;

/** What never reaches a log line. Order matters: the specific prefixes before the general ones. */
const SECRETS: [RegExp, string][] = [
  // Review and invite links carry their credential in the path itself (D-018, D-089).
  [/\/(r|welcome)\/[A-Za-z0-9_-]{8,}/g, "/$1/[redacted]"],
  [/\brfx_session=[^;\s]+/g, "rfx_session=[redacted]"],
  [/\brfx_admin=[^;\s]+/g, "rfx_admin=[redacted]"],
  [/\brfx_[A-Za-z0-9_-]{8,}/g, "rfx_[redacted]"],
  [/\bwhsec_[A-Za-z0-9_-]{8,}/g, "whsec_[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{12,}/g, "[redacted key]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
];

/** Field names whose value is never logged at all. */
const SECRET_KEY = /^pass$|password|passphrase|secret|token|cookie|authorization|api[_-]?key|credential|signature/i;

export function redact(text: string): string {
  let out = text;
  for (const [re, to] of SECRETS) out = out.replace(re, to);
  return out;
}

/** A value made safe to log: strings redacted, secret-named fields dropped, errors flattened. */
export function scrub(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return redact(value);
  if (value instanceof Error) {
    const digest = (value as Error & { digest?: string }).digest;
    return { name: value.name, message: redact(value.message), ...(digest ? { digest } : {}), ...(value.stack ? { stack: redact(value.stack).split("\n").slice(0, 8).join("\n") } : {}) };
  }
  if (depth > 4) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : scrub(v, depth + 1);
    return out;
  }
  return redact(String(value));
}

const json = () => process.env.NODE_ENV === "production" && process.env.LOG_FORMAT !== "text";

// Railway reads these keys as the line's own, so a field by one of these names never shows in its
// log search (the CRM sync's reason went missing that way): such a field is written as detail_<key>.
const RESERVED = new Set(["t", "level", "scope", "msg", "message", "severity", "timestamp"]);
const unreserved = (fields: Fields): Fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => [RESERVED.has(k) ? `detail_${k}` : k, v]));

/** One line, ready to print. Exported for tests; callers use log. */
export function line(level: Level, scope: string, message: string, fields: Fields = {}, now = new Date()): string {
  const safe = scrub(fields) as Fields;
  if (json()) return JSON.stringify({ t: now.toISOString(), level, scope, msg: redact(message), ...unreserved(safe) });
  const rest = Object.keys(safe).length ? ` ${JSON.stringify(safe)}` : "";
  return `[${scope}] ${redact(message)}${rest}`;
}

function write(level: Level, scope: string, message: string, fields?: Fields) {
  try {
    const out = line(level, scope, message, fields);
    if (level === "error") console.error(out);
    else if (level === "warn") console.warn(out);
    else console.log(out);
    // Errors also go to the tracker when one is set up, scrubbed the same way. Server only:
    // the browser has no DSN, and its errors come back through /api/client-error.
    if (level === "error" && typeof window === "undefined" && process.env.ERROR_TRACKER_DSN) void report(scope, redact(message), scrub(fields ?? {}) as Fields);
    // D-428: the server's own count of its errors since it started, for the check after each deploy.
    if (level === "error" && typeof window === "undefined") countError(scope, fields?.ref);
  } catch {
    // A log line must never be why a request or a timer fails.
  }
}

/** `err` as a field: log.error("queue", "job failed", { job_id, err }). */
export const log = {
  info: (scope: string, message: string, fields?: Fields) => write("info", scope, message, fields),
  warn: (scope: string, message: string, fields?: Fields) => write("warn", scope, message, fields),
  error: (scope: string, message: string, fields?: Fields) => write("error", scope, message, fields),
};

/** The message of anything thrown, for a field or a sentence. */
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
