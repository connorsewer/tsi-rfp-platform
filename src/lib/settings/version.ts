/**
 * G-02b. Which commit the site runs, from the variables Railway sets on a deploy from GitHub.
 * The promote workflow tags that commit live-YYYY.MM.DD, so this names the release. Null on a
 * laptop, where the checkout says it.
 */
export interface RunningVersion {
  commit: string;
  branch: string | null;
  title: string | null;
}

export function runningVersion(env: Record<string, string | undefined> = process.env): RunningVersion | null {
  const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim();
  if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) return null;
  const title = env.RAILWAY_GIT_COMMIT_MESSAGE?.split("\n")[0]?.trim().slice(0, 160) || null;
  return { commit: sha.slice(0, 7), branch: env.RAILWAY_GIT_BRANCH?.trim() || null, title };
}

/** The line Settings › System shows. */
export function versionLine(v: RunningVersion | null): string {
  if (!v) return "Running from a local checkout.";
  return `Running commit ${v.commit}${v.branch ? ` from ${v.branch}` : ""}${v.title ? `: ${v.title}` : ""}.`;
}
