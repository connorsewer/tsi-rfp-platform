/**
 * D-428. What the check after each deploy decides, apart from the calls it makes
 * (`scripts/after-deploy.ts`): whether the key is read only, whether the copy that answers is the one
 * we merged, and whether two reads of `site_health` some minutes apart pass. The words follow the
 * weekly walk's: "Passed", "Failed", "Seen, not failing".
 */

import { DISK_LOW_PCT } from "./deep-health";
import { DEFAULT_TEAM_ZONE, validZone, zoneLabel } from "@/lib/time/zone";

/** What `site_health` returns, as far as the check reads it. */
export interface SiteHealth {
  commit: string | null;
  build: string;
  started_at: string;
  /** The team's zone on the server (Settings), so the report names the time the team reads. */
  team_zone?: string;
  key_lanes: string[];
  health: {
    disk: { used_pct: number } | null;
    background: { stalled: { label: string }[] };
    missing_programs: string[];
  };
  errors: { total: number; failing: number; scopes: { scope: string; n: number; fails: boolean }[]; last: { scope: string; ref: string | null; fails: boolean }[] };
}

export interface ListedTool {
  name: string;
  annotations?: { readOnlyHint?: boolean };
}

/**
 * Null when the key can only read; otherwise why the check stops before it reads anything else. Two
 * proofs: every tool the key is served is marked read-only (site_health among them), and site_health
 * says the key's lanes are exactly "read".
 */
export function writeRefusal(tools: ListedTool[], lanes: string[] | null): string | null {
  const site = tools.find((t) => t.name === "site_health");
  if (!site) return "This key is not served site_health. Use a super admin's read-only key.";
  const writes = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
  if (writes.length) return `This key can change things (${writes.slice(0, 3).join(", ")}${writes.length > 3 ? " and more" : ""}). Make a read-only key in Settings › Agents and use that.`;
  if (lanes === null) return null;
  if (lanes.length !== 1 || lanes[0] !== "read") return `This key has the lanes ${lanes.join(", ")}. Make a read-only key in Settings › Agents and use that.`;
  return null;
}

/** The copy we merged answers: its commit starts with the one asked for, or its build id is the one asked for. */
export function isTheMerge(h: Pick<SiteHealth, "commit" | "build">, want: { commit?: string; build?: string }): boolean {
  if (want.build && h.build === want.build) return true;
  // At least 7 characters, so a short guess such as "1" never matches some other commit.
  if (want.commit && want.commit.length >= 7 && h.commit) {
    const a = want.commit.toLowerCase();
    const b = h.commit.toLowerCase();
    return a.startsWith(b) || b.startsWith(a);
  }
  return false;
}

export interface Verdict {
  passed: boolean;
  /** One plain sentence per thing that failed. */
  failed: string[];
  /** Outside errors: shown, never failing. */
  seen: string[];
}

/** The known outside scopes in words; any other scope is shown as it is. */
const OUTSIDE_NAMES: Record<string, string> = {
  crm: "the CRM",
  portals: "the buyer portals",
  email: "the mail service",
  embeddings: "the AI provider",
  backup: "the backup",
  client_stale: "a page still open on the old version",
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Two reads of site_health some minutes apart, and the sign-in page's status at the end. */
export function judge(first: SiteHealth, last: SiteHealth, signInStatus: number): Verdict {
  const failed: string[] = [];
  if (first.started_at !== last.started_at) failed.push("The server restarted while it was watched.");
  const failing = last.errors.scopes.filter((s) => s.fails);
  if (failing.length) {
    const refs = last.errors.last.filter((l) => l.fails && l.ref).map((l) => l.ref);
    failed.push(`The server logged ${count(failing.reduce((a, s) => a + s.n, 0), "error")} of its own (${failing.map((s) => `${s.scope}: ${s.n}`).join(", ")})${refs.length ? `, refs ${refs.slice(0, 3).join(", ")}` : ""}.`);
  }
  if (last.health.missing_programs.length) failed.push(`The server cannot run ${last.health.missing_programs.join(", ")}.`);
  if (last.health.disk && last.health.disk.used_pct >= DISK_LOW_PCT) failed.push(`The volume is ${last.health.disk.used_pct}% full.`);
  if (last.health.background.stalled.length) failed.push(`Background work stopped: ${last.health.background.stalled.map((s) => s.label).join(", ")}.`);
  if (signInStatus !== 200) failed.push(`The sign-in page answered ${signInStatus}.`);
  const seen = last.errors.scopes.filter((s) => !s.fails).map((s) => `Seen, not failing: ${count(s.n, "error")} from ${OUTSIDE_NAMES[s.scope] ?? s.scope}.`);
  return { passed: failed.length === 0, failed, seen };
}

/** "14:02", in the team's zone. */
export const clock = (iso: string, zone: string = DEFAULT_TEAM_ZONE) => new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** The report, for example "Commit 1c87c75 started 14:02. Watched 30 minutes. No errors. Passed." */
export function report(last: SiteHealth, minutes: number, v: Verdict): string {
  const zone = validZone(last.team_zone) ?? DEFAULT_TEAM_ZONE;
  const head = `Commit ${last.commit ?? last.build} started ${clock(last.started_at, zone)} ${zoneLabel(zone)}. Watched ${count(minutes, "minute")}.`;
  const lines = [v.failed.length ? `${head} Failed.` : `${head} ${last.errors.total ? "No errors of its own." : "No errors."} Passed.`];
  lines.push(...v.failed, ...v.seen);
  lines.push("Not counted here: proxy 502s during the restart. Read Railway's logs.");
  return lines.join("\n");
}

/** A line never carries the key, whatever happens. */
export const withoutKey = (text: string, key: string | undefined) => (key ? text.split(key).join("[key]") : text).replace(/rfx_[A-Za-z0-9_-]{8,}/g, "[key]");
