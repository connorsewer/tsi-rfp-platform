/**
 * `DATABASE_PATH=data/ask-fixture.sqlite npx tsx scripts/seed-ask-fixture.ts`
 *
 * Eval tool, not part of the app. Builds the Ask eval fixture (docs/evals/ask.md, "The fixture") so
 * Ask's scenarios run against the same people, RFPs and planted lines every time: SA, W1, W2, V and X;
 * DRAFT with its 20 questions, TRIAGE (the UI fixture's SGI 26-26), PLAN, CLOSED, PRACTICE and
 * PLANTED; one planted line per untrusted source.
 *
 * It refuses the live demo db. It wipes the target file first. Nothing calls a model.
 * What it holds is `seedAskFixture`'s (src/lib/ask/eval/fixture.ts), at ASK_FIXTURE_NOW.
 */
import fs from "node:fs";
import path from "node:path";
import { openDb } from "@/lib/domain/db";
import { seedAskFixture } from "@/lib/ask/eval/fixture";

const target = process.env.DATABASE_PATH;
if (!target || path.resolve(target) === path.resolve("./data/rfp.sqlite")) {
  console.error("Set DATABASE_PATH to a scratch file (for example data/ask-fixture.sqlite). The live demo db is never touched.");
  process.exit(1);
}
fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.resolve(target) + suffix, { force: true });

const fx = seedAskFixture(openDb(target));

console.log(`Seeded ${target} at ${fx.now}: ${Object.keys(fx.people).length} people, ${Object.keys(fx.rfps).length} RFPs, DRAFT with ${Object.keys(fx.questions).length} questions in ${fx.sections.length} sections, ${Object.keys(fx.planted).length} planted lines.`);
