import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { SGI } from "./every-page";

/**
 * D-557. While a step runs, the status line asks the RFP's chain call every 4 seconds and reads the
 * whole page again only when something on the page moved. New words for the running step change
 * the line with no page read; the step landing reads the page once and toasts what came back.
 */
test.describe("the status line while a step runs", () => {
  let db: Database.Database;
  const job_id = randomUUID();
  test.beforeAll(() => {
    db = new Database(E2E.db);
  });
  test.afterAll(() => {
    db.prepare("delete from jobs where job_id = ?").run(job_id);
    db.close();
  });

  test("new words change the line without reading the page; the step landing reads it once", async ({ page }) => {
    const now = () => new Date().toISOString();
    db.prepare(
      `insert into jobs (job_id, kind, rfp_id, correlation_id, payload, status, progress, progress_message, created_at, started_at, heartbeat_at, attempts)
       values (?, 'coverage', ?, 'e2e', '{}', 'running', 0.1, 'Reading part 1', ?, ?, ?, 1)`,
    ).run(job_id, SGI, now(), now(), now());

    let pageReads = 0;
    let chainAsks = 0;
    page.on("request", (r) => {
      if (r.url().includes(`/api/rfps/${SGI}/chain`)) chainAsks++;
      else if (r.headers()["rsc"] === "1" && !r.headers()["next-router-prefetch"] && new URL(r.url()).pathname.startsWith(`/rfps/${SGI}`)) pageReads++;
    });

    await page.goto(`/rfps/${SGI}/requirements`);
    const line = page.getByRole("status").filter({ hasText: "Working on it" });
    await expect(line).toContainText("Reading part 1");

    db.prepare("update jobs set progress_message = 'Reading part 2', heartbeat_at = ? where job_id = ?").run(now(), job_id);
    await expect(line).toContainText("Reading part 2", { timeout: 10_000 });
    expect(chainAsks).toBeGreaterThanOrEqual(1);
    expect(pageReads).toBe(0);

    db.prepare("update jobs set status = 'succeeded', progress = 1, progress_message = 'Read 3 questions against the library.', finished_at = ? where job_id = ?").run(now(), job_id);
    await expect(page.getByText("Read 3 questions against the library.").first()).toBeVisible({ timeout: 10_000 });
    await expect(line).toHaveCount(0);
    expect(pageReads).toBe(1);
    // Nothing runs now, so the line stops asking.
    const asked = chainAsks;
    await page.waitForTimeout(5_000);
    expect(chainAsks).toBe(asked);
  });
});
