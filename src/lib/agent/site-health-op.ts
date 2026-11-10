import { deepHealth } from "@/lib/shell/deep-health";
import { currentBuild } from "@/lib/shell/build-id";
import { errorCount, failsDeploy } from "@/lib/log/error-count";
import { runningVersion } from "@/lib/settings/version";
import { define, type Op } from "./ops";
import { superAdmin } from "./usage-op";
import { teamZone } from "@/lib/time/zone";

/**
 * D-428. The check after each deploy reads this: which commit and build this copy of the server runs and
 * since when, its deep health (what `/api/health?deep=1` gives a super admin: missing programs, disk,
 * stalled jobs, reachable providers), and the errors it logged since it started (scope and ref only),
 * each scope marked as failing the deploy or seen, not failing. It also says the calling key's lanes, so
 * the check can refuse a key that could write. A super admin's key only: anyone else is refused and
 * learns nothing, and it must never be opened to any other key: it names the commit, the build and the
 * errors of the running copy. It reads; it writes nothing. Calls count against the key's rate (D-125).
 */

const NOT_SUPER_ADMIN = "site_health is a super admin's: ask one to make a read-only key for it in Settings › Agents.";

export function siteHealthErrors() {
  const e = errorCount();
  const scopes = Object.entries(e.by_scope).map(([scope, n]) => ({ scope, n, fails: failsDeploy(scope) }));
  return {
    since: e.since,
    total: e.total,
    failing: scopes.filter((s) => s.fails).reduce((a, s) => a + s.n, 0),
    scopes,
    last: e.last.map((l) => ({ ...l, fails: failsDeploy(l.scope) })),
  };
}

export const SITE_HEALTH_OP: Op = define({
  name: "site_health",
  title: "Site health",
  description:
    "A super admin's read of the copy of Signet that is running: its commit, build and start time, its deep health (missing programs, disk, stalled jobs, providers), the errors it logged since it started (where and a reference, never the words) and this key's lanes. For the check after a deploy.",
  kind: "read",
  input: {},
  run: async ({ db, agent }) => {
    if (!superAdmin(db, agent)) return { error: NOT_SUPER_ADMIN };
    return {
      commit: runningVersion()?.commit ?? null,
      build: currentBuild(),
      // When this process started: the same on every read, so the check can tell a restart.
      started_at: new Date(performance.timeOrigin).toISOString(),
      team_zone: teamZone(),
      key_lanes: [...agent.lanes].sort(),
      health: await deepHealth(db),
      errors: siteHealthErrors(),
    };
  },
});
