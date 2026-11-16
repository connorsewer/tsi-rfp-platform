/**
 * Run by tests/e2e/seed.ts: invites for two more super admins, whose links specs open in contexts of their own
 * (second-person.ts). Joanna is for specs that save, so the first super admin's record stays as the seed left it.
 * Neil never acts, so Today still shows him the full welcome (onboarding.ts welcomeRetired), which
 * press-areas.spec.ts measures. The tokens are made here and never stored in the database, only their hashes.
 */
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { invite } from "@/lib/auth/accounts";
import { openDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);

function inviteLink(name: string, email: string, file: string) {
  const person = db.select().from(people).where(eq(people.name, name)).get();
  if (!person) throw new Error(`The UI fixture has no ${name}: has seedUiFixture changed?`);
  const made = invite(db, { person_id: person.person_id, role: "super_admin", actor_id: "nikki.parker", email });
  if (!made.ok || !made.token) throw new Error(made.message);
  fs.writeFileSync(file, `/welcome/${made.token}`);
}

inviteLink("Joanna Budish", "joanna.e2e@example.com", process.env.E2E_INVITE_FILE!);
inviteLink("Neil Carter", "neil.e2e@example.com", process.env.E2E_NEWCOMER_INVITE_FILE!);
