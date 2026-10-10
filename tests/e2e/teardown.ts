import fs from "node:fs";
import Database from "better-sqlite3";
import { E2E } from "../../playwright.config";
import { writeBaselineIfAsked } from "./axe";

/**
 * No press may reach a model. The server has no key, and where the fixture's own AI runs and jobs end is
 * marked at seed time (seed-review-link.ts). Some pages check things for themselves when opened, billed to the
 * app (spend_owner "system"): Drafting refreshes its reworded-question check, a Library search reranks.
 * Those are what opening the page costs on live too, so they are left out; a run billed to a person, or
 * any other job, means a press started a model call or queued one, and fails the whole run.
 */
const OPENED_PAGE_JOBS = ["reworded_questions"];

export default async function teardown() {
  writeBaselineIfAsked();
  if (!fs.existsSync(E2E.db) || !fs.existsSync(E2E.seededFile)) return;
  const seeded = JSON.parse(fs.readFileSync(E2E.seededFile, "utf8")) as { ai_runs: number; jobs: number };
  const db = new Database(E2E.db, { readonly: true });
  try {
    const count = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
    const runs = count("select count(*) as n from ai_runs where rowid > ? and coalesce(spend_owner, '') <> 'system'", seeded.ai_runs);
    const jobs = count(`select count(*) as n from jobs where rowid > ? and kind not in (${OPENED_PAGE_JOBS.map(() => "?").join(", ")})`, seeded.jobs, ...OPENED_PAGE_JOBS);
    if (runs > 0 || jobs > 0) throw new Error(`The browser checks started ${runs} AI run(s) and queued ${jobs} job(s). No spec may press anything that calls a model.`);
  } finally {
    db.close();
  }
}
