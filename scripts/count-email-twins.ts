/**
 * `npx tsx scripts/count-email-twins.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-email-twins.ts`)
 *
 * Before addresses are compared with case and spaces set aside everywhere: whether any two People rows, or two
 * sign-ins, now read as one address. Opens the database DATABASE_PATH names read-only, so it runs no migration
 * and writes nothing. Prints counts only, never an address or a name.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { countEmailTwins } from "@/lib/people/email-twins";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const t = countEmailTwins(db);
db.close();
console.log(`${t.people} people have an address. ${t.shared} addresses are shared by two or more people (at most ${t.newlyShared} of them newly, by this change). ${t.sharedBySignIns} shared addresses have two or more sign-ins; each still signs in with their own password.`);
