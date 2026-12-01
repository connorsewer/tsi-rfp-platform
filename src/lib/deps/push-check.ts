/**
 * AGENTS.md "How work runs": run `npm run check:push` before every push. It records the tree it starts on, and when it
 * passes it stamps that tree, only if nothing moved or changed while it ran. The git pre-push hook (.githooks/pre-push,
 * set up by `npm install`) lets a push through when it sends the stamped tree or needs no check, and refuses it at once
 * otherwise. The hook never runs the check itself: it takes about 10 minutes, longer than a shell waits.
 */

export type RefUpdate = {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
};
/** One ref the push sends: its tree, and the files it changes against what the remote has (or against main for a new branch). */
export type Push = { update: RefUpdate; tree: string; files: string[] };
export type PushDecision = { ok: boolean; reason: string };

const isZero = (sha: string) => /^0+$/.test(sha);

/** The lines git writes to a pre-push hook: `<local ref> <local sha> <remote ref> <remote sha>`. */
export function parsePushLines(text: string): RefUpdate[] {
  return text
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({
      localRef,
      localSha,
      remoteRef,
      remoteSha,
    }));
}

/** The same rule as CI's plan step: only Markdown, and none of it in a folder whose Markdown a check reads. */
export function docsOnly(files: string[]): boolean {
  return files.every(
    (f) => f.endsWith(".md") && !/^(?:src|evals|scripts|docs\/recon)\//.test(f),
  );
}

/** A ref the check need not read: a delete, a tag, no change, or Markdown only. */
export const needsNoCheck = (p: Push) =>
  isZero(p.update.localSha) ||
  p.update.remoteRef.startsWith("refs/tags/") ||
  docsOnly(p.files);

export function decidePush(
  pushes: Push[],
  passedTree: string | null,
): PushDecision {
  const left = pushes.filter((p) => !needsNoCheck(p) && p.tree !== passedTree);
  if (left.length === 0)
    return {
      ok: true,
      reason: "check:push passed on these files, or the push needs no check.",
    };
  return {
    ok: false,
    reason: `check:push has not passed on what ${left[0].update.localRef} sends. Commit everything, run npm run check:push (about 10 minutes), then push again.`,
  };
}

/** The stamp: the tree check:push started on, if the directory was clean then and is the same tree and still clean now. */
export function treeToStamp(
  start: { tree: string; clean: boolean } | null,
  end: { tree: string; clean: boolean },
): string | null {
  if (!start || !start.clean || !end.clean || start.tree !== end.tree)
    return null;
  return end.tree;
}
