import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { checkA11y } from "./axe";

/**
 * The pages people use every day, signed in as the first super admin, each read by axe once its
 * heading shows. Nothing here presses anything that calls a model (teardown.ts holds the run to that),
 * and nothing asserts on counts that move as the fixture grows.
 */
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

// Nothing a page runs may break the enforced script policy (D-110): every refusal the browser reports
// on any page a test opens fails that test.
const refused: string[] = [];
test.beforeEach(async ({ page }) => {
  await page.exposeFunction("e2eRefused", (what: string) => refused.push(what));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { e2eRefused(w: string): void }).e2eRefused(`${e.violatedDirective} ${e.blockedURI} on ${location.pathname}`)));
});
test.afterEach(() => expect(refused.splice(0), "the script policy refused something").toEqual([]));

/** Opens a page and waits for what proves it rendered: its heading inside the main landmark. */
async function visit(page: Page, url: string) {
  const response = await page.goto(url);
  expect(response?.status(), `${url} answered`).toBeLessThan(400);
  await expect(page.locator("#main").getByRole("heading", { level: 1 }).first()).toBeVisible();
  // A track or chip row shows as a select where it wouldn't fit, once the page has measured it.
  await page.waitForFunction(() => !document.querySelector('[data-slot="fit"]:not([data-measured])'));
}

test("Today", async ({ page }, testInfo) => {
  await visit(page, "/today");
  await checkA11y(page, "/today", testInfo);
});

test("an RFP through its stages", async ({ page }, testInfo) => {
  for (const stage of ["decision", "requirements", "plan", "drafting", "review", "package", "submission"]) {
    await test.step(stage, async () => {
      await visit(page, `/rfps/${SGI}/${stage}`);
      await checkA11y(page, `/rfps/[rfp_id]/${stage}`, testInfo);
    });
  }
});

test("Library: home, a search and one entry", async ({ page }, testInfo) => {
  await visit(page, "/content");
  await checkA11y(page, "/content", testInfo);

  await visit(page, "/content/search?q=security");
  await checkA11y(page, "/content/search", testInfo);

  await visit(page, "/content");
  const entry = page.locator('#main a[href^="/content/"]').filter({ hasNot: page.locator("svg:only-child") });
  const href = await entry.evaluateAll((links) => links.map((a) => a.getAttribute("href")!).find((h) => /^\/content\/[0-9a-z-]{8,}$/i.test(h)));
  expect(href, "the Library home links to at least one entry").toBeTruthy();
  await visit(page, href!);
  await checkA11y(page, "/content/[id]", testInfo);
});

test("People and Settings", async ({ page }, testInfo) => {
  for (const url of ["/people", "/settings", "/settings/system"]) {
    await visit(page, url);
    await checkA11y(page, url, testInfo);
  }
});

test("Ask opens and closes", async ({ page }, testInfo) => {
  await visit(page, "/today");
  await page.getByRole("button", { name: /^Ask/ }).click();
  const close = page.getByRole("button", { name: "Close Ask" });
  await expect(close).toBeVisible();
  await checkA11y(page, "/today (Ask open)", testInfo);
  await close.click();
  await expect(close).toBeHidden();
});

test.describe("a review link, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the reviewer's page", async ({ page }, testInfo) => {
    const path = fs.readFileSync(E2E.reviewLinkFile, "utf8").trim();
    expect(path).toMatch(/^\/r\/[\w-]+$/);
    const response = await page.goto(path);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await checkA11y(page, "/r/[token]", testInfo);
  });
});
