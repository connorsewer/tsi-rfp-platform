import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ask_parts } from "@/lib/domain/schema";
import { pickerRoster } from "@/lib/people/directory";

/**
 * WO-ask step 2 (S2d-3). The people a person @-mentions in their own message, picked from the "@"
 * menu (R5b sends each as `{ person_id }`). Each id resolves against the People roster on the
 * server, and the resolved list rides on the person's own message as one data part. A name typed
 * in the message mentions no one: text can be pasted from anywhere, so only a pick names a person
 * (oversight on S2d-3). Only that part names an expert for an act (`sme_question_draft`'s `to`), so
 * words Ask read anywhere else can never choose who is asked.
 */

export interface Mention {
  person_id: string;
  name: string;
}

/** The data part a message's mentions ride on. */
export const MENTIONS_PART = "data-mentions";
/** The most people one message mentions. */
export const MAX_MENTIONS = 10;

/** The people picked for this message, each on People, at most `MAX_MENTIONS`. An id not on People is dropped. */
export function resolveMentions(db: Db, picked: ReadonlyArray<{ person_id: string }> = []): Mention[] {
  if (!picked.length) return [];
  const byId = new Map(pickerRoster(db).map((p) => [p.person_id, p] as const));
  const out = new Map<string, Mention>();
  for (const { person_id } of picked) {
    const p = byId.get(person_id);
    if (p && out.size < MAX_MENTIONS && !out.has(p.person_id)) out.set(p.person_id, { person_id: p.person_id, name: p.name });
  }
  return [...out.values()];
}

/** The line the model reads beside the message: who the person mentioned, by name and id. */
export const mentionsText = (people: readonly Mention[]) => `I mentioned: ${people.map((p) => `${p.name} (${p.person_id})`).join(", ")}.`;

/** The people the person mentioned in this turn's own message, from its saved data part. */
export function mentionedIn(db: Db, turn_id: string): Mention[] {
  const parts = db
    .select({ part: ask_parts.part })
    .from(ask_parts)
    .where(and(eq(ask_parts.turn_id, turn_id), eq(ask_parts.role, "user")))
    .all();
  const found = parts.find((p) => p.part.type === MENTIONS_PART)?.part as { data?: { people?: unknown } } | undefined;
  const people = Array.isArray(found?.data?.people) ? found.data.people : [];
  return people.filter((p): p is Mention => typeof p?.person_id === "string" && typeof p?.name === "string");
}
