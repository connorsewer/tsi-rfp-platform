import fc from "fast-check";
import { memoryDb } from "@/lib/domain/db";
import { FIXTURE_PEOPLE } from "./fixture-people";
import { seedPeople } from "./people";

// D-447: every in-memory test database starts with the fixture people's rows (see fixture-people.ts).
memoryDb.opened = (db) => seedPeople(db, ...FIXTURE_PEOPLE);

// Property tests draw the same cases on every run, so a test that passes today never goes red on an unrelated PR.
// To replay a failure's printed seed, or to explore new cases, run with FC_SEED=<number>.
fc.configureGlobal({ seed: Number(process.env.FC_SEED) || 20261204 });
