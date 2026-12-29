import { startsWithModule } from "@/lib/domain/actor-ids";

/** The name an erased person's row and the record go by. */
export const FORMER_COLLEAGUE = "Former colleague";
/** An erased person's actor id starts with this. */
export const FORMER_PREFIX = "former.";

/** Whether a People row was erased: it carries the placeholder name and nothing else. */
export const isErased = (p: { name: string; email: string | null }) => p.name.startsWith(`${FORMER_COLLEAGUE} `) && !p.email;

/**
 * Display names for actor ids. Humans are `first.last` (CONVENTIONS.actorIds); people rows
 * use uuids, so a roster lookup comes first and the id is prettified otherwise.
 * Signet's own ids (`module.function`, `actor-ids.ts`) read as "Signet"; an agent or the CRM keeps its id.
 */
export function actorName(actorId: string | null | undefined, roster?: Map<string, string>): string {
  if (!actorId) return "Nobody";
  if (actorId.startsWith(FORMER_PREFIX)) return FORMER_COLLEAGUE;
  // Signet's own id (extract.placeSet, retrieve.importDocuments) is Signet. An agent or the CRM is not.
  if (startsWithModule(actorId) && !actorId.startsWith("agent.") && !actorId.startsWith("crm.")) return "Signet";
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
