import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { WALK } from "../../playwright.walk.config";
import { unlinkData } from "@/lib/walk/guard";

/**
 * D-428. After the walk: no model answered and nothing was spent. A flow may save an answer, which starts
 * the checks after a save; with no key they stop at once with an error and cost nothing, and that is
 * allowed. Any run a model answered, or any run with a cost, fails the walk. Then the data/ link goes and
 * the temp folder with its database and files is deleted. When a model answered, the folder stays to read.
 */
export default async function teardown() {
  unlinkData();
  const seededFile = path.join(WALK.dir, "seeded.json");
  if (fs.existsSync(WALK.db) && fs.existsSync(seededFile)) {
    const seeded = JSON.parse(fs.readFileSync(seededFile, "utf8")) as { ai_runs: number };
    const db = new Database(WALK.db, { readonly: true });
    try {
      const answered = (db.prepare("select count(*) as n from ai_runs where rowid > ? and (status <> 'error' or coalesce(cost_usd, 0) > 0)").get(seeded.ai_runs) as { n: number }).n;
      if (answered > 0) throw new Error(`A model answered ${answered} time(s) during the walk. The walk spends nothing: find the flow that reached a model.`);
    } finally {
      db.close();
    }
  }
  if (process.env.E2E_DIR_MADE && !process.env.WALK_KEEP) fs.rmSync(WALK.dir, { recursive: true, force: true });
}
