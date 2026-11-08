import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * The evidence panel after a save on the page (evidence-cache.ts). With Evidence open on a fact, a
 * rename shows the new name in the panel without a page load, the panel reads the fact again once
 * and only once, and it never goes empty while it does. The name is put back at the end.
 *
 * The renames are acts, and an act by the e2e person retires Today's welcome (onboarding.ts
 * welcomeRetired), which press-areas.spec.ts counts. So these run as a second super admin, Joanna,
 * signed in once from the invite the seed made (seed-second-person.ts): the first one's record is untouched.
 */

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const FACT = "operational-scale-agents";
const NAME = "Operational scale — agents";
const JOANNA = path.join(path.dirname(E2E.storageState), "joanna.json");

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });
  await page.goto(fs.readFileSync(E2E.inviteFile, "utf8"));
  await page.getByLabel("New password").fill("e2e-only-password-0002");
  await page.getByLabel("Type it again").fill("e2e-only-password-0002");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL("**/today");
  await page.context().storageState({ path: JOANNA });
  await page.context().close();
});
test.use({ storageState: JOANNA });

async function rename(page: Page, to: string) {
  const panel = page.getByRole("complementary", { name: "Evidence" });
  await panel.getByRole("button", { name: "Rename or change unit" }).click();
  await panel.getByLabel("Name").fill(to);
  await panel.getByRole("button", { name: "Save" }).click();
}

test("a save on the page shows the new evidence in the open panel, read once, with no empty moment", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/evidence?")) reads.push(new URL(r.url()).searchParams.get("ev") ?? "");
  });
  await page.goto(`/rfps/${SGI}/drafting?ev=${encodeURIComponent(`fact:${FACT}`)}`);
  const panel = page.getByRole("complementary", { name: "Evidence" });
  await expect(panel.getByText(NAME).first()).toBeVisible();
  expect(reads).toEqual([`fact:${FACT}`]);

  // From here on, every change to the panel is looked at: it must always still hold the fact's stewardship.
  await page.evaluate(() => {
    const aside = document.querySelector('aside[aria-label="Evidence"]')!;
    const w = window as unknown as { e2eEmpty: number };
    w.e2eEmpty = 0;
    new MutationObserver(() => {
      if (!aside.textContent?.includes("Next check")) w.e2eEmpty++;
    }).observe(aside, { subtree: true, childList: true, characterData: true });
  });

  await rename(page, `${NAME} (renamed)`);
  await expect(panel.getByText(`${NAME} (renamed)`).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(reads).toEqual([`fact:${FACT}`, `fact:${FACT}`]);
  expect(await page.evaluate(() => (window as unknown as { e2eEmpty: number }).e2eEmpty)).toBe(0);

  await rename(page, NAME);
  await expect(panel.getByText(`${NAME} (renamed)`)).toHaveCount(0);
  await expect(panel.getByText(NAME).first()).toBeVisible();
});

test("when the read again after a save fails, the panel says so with Retry and does not show the old evidence", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/rfps/${SGI}/drafting?ev=${encodeURIComponent(`fact:${FACT}`)}`);
  const panel = page.getByRole("complementary", { name: "Evidence" });
  await expect(panel.getByText(NAME).first()).toBeVisible();

  // Every read of the evidence fails from here, as when the server is restarting.
  await page.route("**/api/evidence?*", (route) => route.fulfill({ status: 503, body: "" }));
  await rename(page, `${NAME} (failed read)`);
  await expect(panel.getByText("The evidence did not load.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(panel.getByText(NAME)).toHaveCount(0);

  // The server answers again: Retry shows the saved name.
  await page.unroute("**/api/evidence?*");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByText(`${NAME} (failed read)`).first()).toBeVisible();

  await rename(page, NAME);
  await expect(panel.getByText(`${NAME} (failed read)`)).toHaveCount(0);
  await expect(panel.getByText(NAME).first()).toBeVisible();
});
