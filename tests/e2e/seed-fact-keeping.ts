/**
 * L-34: Library › Facts draws a keeping column (Owner, Last checked, Next check) only while its rows differ. One kept,
 * checked fact on a different cycle makes all three differ, so facts-keeping.spec.ts has its pickers on every row.
 * It leaves Clearlake acquisitions alone: the spec changes that fact's owner and day and puts them back.
 */
import { asc, eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, people } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const fact = db.select({ fact_id: facts_registry.fact_id }).from(facts_registry).where(eq(facts_registry.label, "Company revenue")).get();
const owner = db.select({ id: people.person_id }).from(people).orderBy(asc(people.name)).get();
if (!fact) throw new Error("The fixture has no Company revenue fact: has the registry fixture changed?");
if (!owner) throw new Error("The fixture has no people.");
const kept = { owner_id: owner.id, review_every_days: 180, confirmed_at: "2026-10-01T15:00:00.000Z", confirmed_by: owner.id };
db.insert(fact_stewardship).values({ fact_id: fact.fact_id, ...kept }).onConflictDoUpdate({ target: fact_stewardship.fact_id, set: kept }).run();
