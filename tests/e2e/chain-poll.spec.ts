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
  test.beforeAll(() => {
    db = new Database(E2E.db);
  });
  test.afterAll(() => {
    db.prepare("delete from jobs where correlation_id = 'e2e-chain-poll'").run();
    db.close();
  });

  test("new words change the line without reading the page; the step landing reads it once", async ({ page }) => {
    const job_id = randomUUID();
    const now = () => new Date().toISOString();
    db.prepare(
      `insert into jobs (job_id, kind, rfp_id, correlation_id, payload, status, progress, progress_message, created_at, started_at, heartbeat_at, attempts)
       values (?, 'coverage', ?, 'e2e-chain-poll', '{}', 'running', 0.1, 'Reading part 1', ?, ?, ?, 1)`,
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
  });

  test("a page read that is lost is asked for again, and the line still lands", async ({ page }) => {
    const job_id = randomUUID();
    const now = () => new Date().toISOString();
    db.prepare(
      `insert into jobs (job_id, kind, rfp_id, correlation_id, payload, status, progress, progress_message, created_at, started_at, heartbeat_at, attempts)
       values (?, 'coverage', ?, 'e2e-chain-poll', '{}', 'running', 0.1, 'Reading part 1', ?, ?, ?, 1)`,
    ).run(job_id, SGI, now(), now(), now());

    await page.goto(`/rfps/${SGI}/requirements`);
    const line = page.getByRole("status").filter({ hasText: "Working on it" });
    await expect(line).toContainText("Reading part 1");

    // The first page read after the step lands never comes back, as when a restart drops it.
    let dropped = 0;
    await page.route(
      (url) => url.pathname.startsWith(`/rfps/${SGI}`),
      (route) => {
        const h = route.request().headers();
        if (h["rsc"] === "1" && !h["next-router-prefetch"] && dropped === 0) {
          dropped++;
          return new Promise<void>(() => {});
        }
        return route.continue();
      },
    );
    db.prepare("update jobs set status = 'succeeded', progress = 1, progress_message = 'Read 4 questions against the library.', finished_at = ? where job_id = ?").run(now(), job_id);
    await expect.poll(() => dropped, { timeout: 10_000 }).toBe(1);
    await expect(line).toHaveCount(0, { timeout: 25_000 });
  });
});
