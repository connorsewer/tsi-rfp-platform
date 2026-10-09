import type { Db } from "@/lib/domain/db";
import { log } from "@/lib/log/logger";
import { sqliteStore } from "./request-guard";

/**
 * G-32a. What the browser says the page script policy (D-110) blocked, or would have blocked in
 * report mode. Only the rule, what kind of thing was blocked (a keyword, or just the origin it came
 * from) and the page's path with any link token taken out are kept; the script sample and full URLs
 * never are. Each report is logged on one line and counted per rule for a week, for Settings › System.
 */

const DIRECTIVES = new Set([
  "default-src", "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr",
  "img-src", "font-src", "connect-src", "worker-src", "object-src", "base-uri", "form-action", "frame-ancestors",
  "frame-src", "child-src", "media-src", "manifest-src", "require-trusted-types-for", "trusted-types",
]);
const KEYWORDS = new Set(["inline", "eval", "wasm-eval", "self", "trusted-types-policy", "trusted-types-sink"]);
/** Paths whose next segment is a credential: review links, intake files and invites. */
const TOKEN_PATHS = /^\/(r|welcome)\/[^/]+/;

export const CSP_SCOPE = "csp_reports";
export const CSP_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Reports read from one post; a browser batches a handful at most. */
const MAX_PER_POST = 20;

export interface CspViolation {
  directive: string;
  blocked: string;
  page: string;
  disposition: "enforce" | "report";
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

function directiveOf(raw: string): string {
  const d = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return DIRECTIVES.has(d) ? d : "other";
}

function blockedOf(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (!v) return "unknown";
  if (KEYWORDS.has(v)) return v;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "wss:" || u.protocol === "ws:" ? u.origin : u.protocol.replace(/:$/, "");
  } catch {
    return /^[a-z-]+$/.test(v) && v.length <= 20 ? v : "other";
  }
}

function pageOf(raw: string): string {
  try {
    const path = new URL(raw).pathname.replace(TOKEN_PATHS, (_, p: string) => `/${p}/…`);
    return path.slice(0, 200);
  } catch {
    return "unknown";
  }
}

/** The violations in a report post, in either the old `report-uri` shape or the Reporting API's. Never throws. */
export function parseCspReports(body: string): CspViolation[] {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return [];
  }
  const bodies: Record<string, unknown>[] = Array.isArray(json)
    ? json.filter((r) => r && typeof r === "object" && (r as { type?: unknown }).type === "csp-violation").map((r) => (r as { body?: Record<string, unknown> }).body ?? {})
    : json && typeof json === "object" && "csp-report" in json
      ? [((json as Record<string, unknown>)["csp-report"] ?? {}) as Record<string, unknown>]
      : [];
  return bodies.slice(0, MAX_PER_POST).map((b) => ({
    directive: directiveOf(text(b["effective-directive"]) || text(b.effectiveDirective) || text(b["violated-directive"])),
    blocked: blockedOf(text(b["blocked-uri"]) || text(b.blockedURL)),
    page: pageOf(text(b["document-uri"]) || text(b.documentURL)),
    disposition: text(b.disposition) === "enforce" ? "enforce" : "report",
  }));
}

/** Logs and counts each violation. */
export function recordCspReports(db: Db, violations: CspViolation[], now = Date.now()): void {
  if (!violations.length) return;
  const store = sqliteStore(db.$client);
  store.prune(CSP_SCOPE, CSP_WINDOW_MS, now);
  for (const v of violations) {
    log.warn("csp", `${v.directive} blocked ${v.blocked}`, { disposition: v.disposition, page: v.page });
    store.hit(CSP_SCOPE, v.directive, CSP_WINDOW_MS, now);
  }
}

/** Reports per rule over each rule's open week, most first. */
export function cspReportCounts(db: Db, now = Date.now()): { directive: string; count: number; since: number }[] {
  return db.$client
    .prepare<[string, number], { key: string; count: number; window_start: number }>("SELECT key, count, window_start FROM request_counters WHERE scope = ? AND window_start > ? ORDER BY count DESC, key")
    .all(CSP_SCOPE, now - CSP_WINDOW_MS)
    .map((r) => ({ directive: r.key, count: r.count, since: r.window_start }));
}
