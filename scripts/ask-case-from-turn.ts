/**
 * `npx tsx scripts/ask-case-from-turn.ts <turn_id> [--db <file>] [--id FLAG-n] [--print]`
 * `npx tsx scripts/ask-case-from-turn.ts --list [--db <file>]`
 *
 * Turns a turn someone flagged as wrong ("This was wrong" under an Ask answer) into a scenario stub
 * for the eval fixture. The stub holds what they asked and the page they asked it on, with `expect`
 * left empty. It goes to `evals/ask/stubs/FLAG-n.json`, where nothing reads it; write what should have
 * happened, reword any real name or number, give it the R- number the coordinator hands out, move it
 * to `evals/ask/scenarios/` and re-record
 * (docs/evals/ask.md, "Real use"). Reads the database and writes nothing else, so it makes no model
 * call and costs nothing. --list shows every flagged turn. The live database
 * is on Railway: run it there, or on a copy, with --db.
 */
import fs from "node:fs";
import path from "node:path";
import { caseStub, STUB_DIR } from "@/lib/ask/case-stub";
import { flaggedTurns } from "@/lib/ask/turn-flags";
import { openAppDb } from "@/lib/domain/db";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(`--${name}`);

function main() {
  const db = openAppDb(opt("db"));
  if (has("list")) {
    const rows = flaggedTurns(db, { open: false });
    if (!rows.length) return console.log("No turns are flagged.");
    for (const r of rows) console.log(`${r.turn_id}  ${r.label ?? "open"}  ${r.question.replace(/\s+/g, " ").slice(0, 70)}`);
    return;
  }
  const turn_id = args.find((a, i) => !a.startsWith("--") && !["--db", "--id"].includes(args[i - 1] ?? ""));
  if (!turn_id) throw new Error("Name the turn: scripts/ask-case-from-turn.ts <turn_id>. --list shows the flagged ones.");
  const made = caseStub(db, turn_id, { id: opt("id") });
  if (!made.ok) throw new Error(made.message);
  const text = `${JSON.stringify(made.stub, null, 2)}\n`;
  if (has("print")) return process.stdout.write(text);
  fs.mkdirSync(STUB_DIR, { recursive: true });
  const file = path.join(STUB_DIR, `${made.id}.json`);
  if (fs.existsSync(file)) throw new Error(`${file} exists. Pass --id FLAG-n for another label.`);
  fs.writeFileSync(file, text);
  console.log(`Wrote ${file}. It holds real words and is git-ignored: never paste it into chat. Fill in expect, reword anything real, ask the coordinator for its R- number, then move it to evals/ask/scenarios/ under that number and re-record.`);
}

main();
