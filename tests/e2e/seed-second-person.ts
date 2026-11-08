/**
 * Run by tests/e2e/seed.ts: an invite for a second super admin, Joanna, whose link a spec opens in a
 * context of its own. A spec that saves as her leaves the first super admin's record as the seed left
 * it: an act by the e2e person retires Today's welcome (onboarding.ts welcomeRetired), which
 * press-areas.spec.ts counts. The token is made here and never stored in the database, only its hash.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { invite } from "@/lib/auth/accounts";
import { openDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const joanna = db.select().from(people).where(eq(people.name, "Joanna Budish")).get();
if (!joanna) throw new Error("The UI fixture has no Joanna Budish: has seedUiFixture changed?");
const made = invite(db, { person_id: joanna.person_id, role: "super_admin", actor_id: "nikki.parker", email: "joanna.e2e@example.com" });
if (!made.ok || !made.token) throw new Error(made.message);
fs.writeFileSync(process.env.E2E_INVITE_FILE!, `/welcome/${made.token}`);
