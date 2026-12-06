/** The name an erased person's row and the record go by. */
export const FORMER_COLLEAGUE = "Former colleague";
/** An erased person's actor id starts with this. */
export const FORMER_PREFIX = "former.";

/** Whether a People row was erased: it carries the placeholder name and nothing else. */
export const isErased = (p: { name: string; email: string | null }) => p.name.startsWith(`${FORMER_COLLEAGUE} `) && !p.email;

/**
 * Display names for actor ids. Humans are `first.last` (AGENTS.md); people rows
 * use uuids, so a roster lookup comes first and the id is prettified otherwise.
 * Signet's own actors (`module.function`) keep their id.
 */
export function actorName(actorId: string | null | undefined, roster?: Map<string, string>): string {
  if (!actorId) return "Nobody";
  if (actorId.startsWith(FORMER_PREFIX)) return FORMER_COLLEAGUE;
  // A reading rule's own id (extract.termsScope, extract.placeSettle, extract.placeSet) is Signet.
  if (actorId.startsWith("extract.")) return "Signet";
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
