import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";

/** Everyone's display name by person id: the roster `actorName` and the pages read names from. */
export function peopleNames(db: Db | Tx): Map<string, string> {
  return new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
}
