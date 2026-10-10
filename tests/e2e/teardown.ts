import fs from "node:fs";
import Database from "better-sqlite3";
import { E2E } from "../../playwright.config";
import { writeBaselineIfAsked } from "./axe";

/**
 * No press may reach a model. The server has no key, and where the fixture's own AI runs and jobs end is
 * marked at seed time (seed-review-link.ts). Two pages check things for themselves when opened, billed to
 * the app: Drafting refreshes its reworded-question check (a job and a judge run), and a Library search
 * reranks (a judge run). Those are what opening the page costs on live too, so exactly those are left
 * out; any other run or job means a press started a model call or queued one, and fails the whole run.
 */
const OPENED_PAGE_JOBS = ["reworded_questions"];
const OPENED_PAGE_JUDGES = ["reworded", "rerank"];

export default async function teardown() {
  writeBaselineIfAsked();
  if (!fs.existsSync(E2E.db) || !fs.existsSync(E2E.seededFile)) return;
  const seeded = JSON.parse(fs.readFileSync(E2E.seededFile, "utf8")) as { ai_runs: number; jobs: number };
  const db = new Database(E2E.db, { readonly: true });
  try {
    const list = (values: string[]) => values.map(() => "?").join(", ");
    const count = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
    const runs = count(
      `select count(*) as n from ai_runs where rowid > ? and not (spend_owner = 'system' and task_id = 'JUDGE' and coalesce(json_extract(output, '$.feature'), '') in (${list(OPENED_PAGE_JUDGES)}))`,
      seeded.ai_runs,
      ...OPENED_PAGE_JUDGES,
    );
    const jobs = count(`select count(*) as n from jobs where rowid > ? and kind not in (${list(OPENED_PAGE_JOBS)})`, seeded.jobs, ...OPENED_PAGE_JOBS);
    if (runs > 0 || jobs > 0) throw new Error(`The browser checks started ${runs} AI run(s) and queued ${jobs} job(s). No spec may press anything that calls a model.`);
  } finally {
    db.close();
  }
  // The run's database and files go once nothing pressed a model; when something did, they stay to read.
  // Failed tests keep their traces in test-results/ and playwright-report/, not here.
  if (process.env.E2E_DIR_MADE) fs.rmSync(process.env.E2E_DIR!, { recursive: true, force: true });
}
