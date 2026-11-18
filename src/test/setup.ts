import { memoryDb } from "@/lib/domain/db";
import { FIXTURE_PEOPLE } from "./fixture-people";
import { seedPeople } from "./people";

// D-447: every in-memory test database starts with the fixture people's rows (see fixture-people.ts).
memoryDb.opened = (db) => seedPeople(db, ...FIXTURE_PEOPLE);
