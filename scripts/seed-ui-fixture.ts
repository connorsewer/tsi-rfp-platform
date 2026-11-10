/**
 * `DATABASE_PATH=data/ui-fixture.sqlite npx tsx scripts/seed-ui-fixture.ts`
 *
 * UI work tool, not part of the app. Builds a small database from the
 * prototype snapshot (`docs/ui/prototypes/data.js`, extracted read-only from the
 * demo db) so the UI can render where Nikki's files and the
 * 3,520-item library aren't available (a cloud session, CI, a fresh clone).
 *
 * It refuses the live demo db. It wipes the target file first. Nothing calls a model.
 * What it holds is `seedUiFixture`'s (src/lib/evals/ui-fixture.ts): the 3 demo RFPs, Saskatchewan
 * at drafting with 84 requirements, 33 unresolved gates, 19 extracted fields, a decision, a tier,
 * a plan, answer 4.01 at version 2 approved over flags, one SME question awaiting response, the 20
 * frozen sources plus the top 60 library items, 4 intake items, one facts row.
 */
import fs from "node:fs";
import path from "node:path";
import { openDb } from "@/lib/domain/db";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { refreshFactLinks } from "@/lib/library/fact-links";

const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite")) {
  console.error("Set DATABASE_PATH to a scratch file (for example data/ui-fixture.sqlite). The live demo db is never touched.");
  process.exit(1);
}
fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.resolve(target) + suffix, { force: true });

const db = openDb(target);
const seeded = seedUiFixture(db);
// The seed writes its rows directly, so the answers' fact links are brought up to date once here,
// as the app's own writes keep them.
refreshFactLinks(db);

console.log(`Seeded ${target}: ${seeded.library_items} library items, ${seeded.requirements} requirements, ${seeded.gates} gates, answer 4.01 v1 and v2.`);
