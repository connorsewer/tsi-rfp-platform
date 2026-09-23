/**
 * Display names for actor ids. Humans are `first.last` (AGENTS.md); people rows
 * use uuids, so a roster lookup comes first and the id is prettified otherwise.
 * System actors (`module.function`) read as "System".
 */
export function actorName(actorId: string | null | undefined, roster?: Map<string, string>): string {
  if (!actorId) return "Nobody";
  const hit = roster?.get(actorId);
  if (hit) return hit;
  if (/^[a-z]+\.[a-z]+$/.test(actorId) && !actorId.includes("_")) {
    return actorId
      .split(".")
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(" ");
  }
  return actorId;
}

export function initials(name: string): string {
  const parts = name.replace(/\(.*?\)/g, "").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
