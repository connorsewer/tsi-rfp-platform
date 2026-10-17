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
