import { inArray } from "drizzle-orm";
import { accounts, people } from "@/lib/domain/schema";
import { FIXTURE_PEOPLE } from "./fixture-people";
import type { Db } from "@/lib/domain/db";
import { actorName } from "@/lib/shell/people";

/**
 * D-447, for tests only. A fixture that acts as a person gives that person a `people` row, as live does,
 * so the writer reads the id as a person. The name is the one the id already shows.
 * The rule is never widened to make a test pass.
 */
export function seedPeople(db: Db, ...ids: readonly string[]): void {
  for (const person_id of ids) db.insert(people).values({ person_id, name: nameOf(person_id) }).onConflictDoNothing().run();
}

/** A person's name as live holds it: "nikki.parker" is Nikki Parker, and "dana" is Dana. */
const nameOf = (id: string) => (/^[a-z]+$/.test(id) ? id.charAt(0).toUpperCase() + id.slice(1) : actorName(id));

/**
 * A principal's sign-in, as live has it: an `accounts` row under its `person_id` (and the person's row when
 * the fixture has none). For a file that lists People, where a bare `people` row per actor id would show.
 */
export function seedAccounts(db: Db, ...who: readonly { person_id: string; actor_id: string; role?: "super_admin" | "writer" | "viewer" }[]): void {
  for (const p of who) {
    db.insert(people).values({ person_id: p.person_id, name: actorName(p.actor_id) }).onConflictDoNothing().run();
    db.insert(accounts).values({ person_id: p.person_id, actor_id: p.actor_id, role: p.role ?? "writer" }).onConflictDoNothing().run();
  }
}

/** Takes the fixture people out of one database, for a test that lists everyone on People. */
export function clearFixturePeople(db: Db): void {
  db.delete(people).where(inArray(people.person_id, [...FIXTURE_PEOPLE])).run();
}
