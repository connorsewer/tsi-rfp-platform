/**
 * A page left open across a deploy calls code the new build no longer has: a server action whose
 * id changed, or a script chunk that is gone. Trying again can't fix it; only a reload can. Seen
 * live on 2026-10-15 (a Drafting page, "Server Action … was not found on the server"), and on
 * 2026-10-16 (a Requirements page whose server action got the swapping deploy's non-RSC reply).
 */
export function isStaleBuild(error: { name?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const name = error.name ?? "";
  const message = error.message ?? "";
  return (
    name === "UnrecognizedActionError" ||
    name === "ChunkLoadError" ||
    /Server Action "[^"]*" was not found on the server/.test(message) ||
    /Failed to find Server Action/.test(message) ||
    /An unexpected response was received from the server/.test(message) ||
    /Loading (CSS )?chunk [\w./-]+ failed/.test(message)
  );
}

/**
 * The server's answer when a server action's id isn't in its build: the page's code is from the
 * build before. Next throws on it, which would take the page down to its error boundary; the
 * page holds the act instead (`src/components/shell/update-notice.tsx`, D-335).
 */
export function isMissingAction(response: Pick<Response, "headers">): boolean {
  return response.headers.get("x-nextjs-action-not-found") === "1";
}

/** A build id from `/api/build`, or null for anything else (a sign-in page, an error, a proxy's page). */
export function readBuild(body: unknown): string | null {
  const build = (body as { build?: unknown } | null)?.build;
  return typeof build === "string" && /^[\w-]{1,64}$/.test(build) ? build : null;
}
