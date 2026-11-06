import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * D-335: a page left open across a deploy. The check finding a new build shows one line with Reload page; a
 * server action the new build doesn't have is held, so the page keeps what was typed and never shows the error screen.
 */
const FOUND = "Signet was updated. Reload the page to continue.";
const HELD = "Signet was updated. Your last change was not saved. Copy any text you typed, then reload the page.";

test("a new build on the server shows the reload line, once", async ({ page }) => {
  await page.clock.install();
  let asked = 0;
  await page.route("**/api/build", (route) => {
    asked++;
    return route.fulfill({ json: { build: "a-newer-build" } });
  });
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByText(FOUND)).toHaveCount(0);
  // The check starts once the page has hydrated; each minute moved on is one check.
  await expect
    .poll(async () => {
      await page.clock.fastForward(61_000);
      return asked;
    })
    .toBeGreaterThan(0);
  const line = page.getByRole("status").filter({ hasText: FOUND });
  await expect(line).toBeVisible();
  await expect(line.getByRole("button", { name: "Reload page" })).toBeVisible();
  // Checking stops once the line shows.
  const seen = asked;
  await page.clock.fastForward(180_000);
  expect(asked).toBe(seen);
});

test("a check that fails or answers oddly shows nothing", async ({ page }) => {
  await page.clock.install();
  await page.route("**/api/build", (route) => route.fulfill({ status: 502, body: "Application failed to respond" }));
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.clock.fastForward(61_000);
  await page.unroute("**/api/build");
  await page.route("**/api/build", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><p>Sign in</p>" }));
  await page.clock.fastForward(61_000);
  await expect(page.getByText(FOUND)).toHaveCount(0);
});

test.describe("a review link, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("an act the new build doesn't have is held, and the typed reason stays", async ({ page }) => {
    const path = fs.readFileSync(E2E.reviewLinkFile, "utf8").trim();
    await page.goto(path);
    // The fixture's answer has a statement the records do not support, so the reviewer starts at the choices.
    await page.getByRole("button", { name: "Say what to change" }).click();
    await page.getByRole("radio", { name: "Say what to change" }).check();
    const reason = page.getByRole("textbox", { name: /^Reason/ });
    await reason.fill("Is the 2024 figure still current?");
    // What the server answers when the action's id is not in its build.
    await page.route(path, (route) =>
      route.request().method() === "POST" && route.request().headers()["next-action"]
        ? route.fulfill({ status: 404, headers: { "x-nextjs-action-not-found": "1" }, contentType: "text/plain", body: "Server action not found." })
        : route.fallback(),
    );
    await page.getByRole("button", { name: /^Record your review/ }).click();
    // The sheet's own line; the page's line behind it can still be in the tree for a moment before it goes inert.
    await expect(page.getByRole("dialog").getByRole("status").filter({ hasText: HELD })).toBeVisible();
    await expect(reason).toHaveValue("Is the 2024 figure still current?");
    await expect(page.getByText("This page didn’t load")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Signet was updated" })).toHaveCount(0);
    // The sheet is modal, so the page's own line is inert behind it: the same line shows in the sheet, announced there.
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("status")).toContainText(HELD);
    // A second press of the same act changes nothing: one line in the sheet, its button not spinning.
    await sheet.getByRole("button", { name: /^Record your review/ }).click({ force: true });
    await expect(sheet.getByText(HELD)).toHaveCount(1);
    await expect(sheet.locator('[data-pending] [data-slot="spinner"]')).toBeHidden();
    // Reload page is reached and pressed from the keyboard inside the sheet.
    const reload = sheet.getByRole("button", { name: "Reload page" });
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(reload).toBeFocused({ timeout: 200 });
    }).toPass({ timeout: 10_000 });
    await Promise.all([page.waitForEvent("load"), page.keyboard.press("Enter")]);
    await expect(page.getByText(HELD)).toHaveCount(0);
  });

  test("in the open sheet, Reload page takes a pointer press and is 44 px tall on a touch screen", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const path = fs.readFileSync(E2E.reviewLinkFile, "utf8").trim();
    await page.goto(E2E.baseURL + path);
    await page.getByRole("button", { name: "Say what to change" }).click();
    await page.getByRole("radio", { name: "Say what to change" }).check();
    await page.getByRole("textbox", { name: /^Reason/ }).fill("Is the 2024 figure still current?");
    await expect(async () => {
      await page.evaluate(() => void fetch(location.href, { method: "POST", headers: { "next-action": "00deadbeef" }, body: "[]" }));
      await expect(page.getByRole("dialog").getByText(HELD)).toBeVisible({ timeout: 1_000 });
    }).toPass();
    const reload = page.getByRole("dialog").getByRole("button", { name: "Reload page" });
    expect((await reload.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await Promise.all([page.waitForEvent("load"), reload.click()]);
    await expect(page.getByText(HELD)).toHaveCount(0);
    await context.close();
  });
});

test("after a held act, a link press still opens its page, as a full load", async ({ page }) => {
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  // A server action id the build does not have, sent once the page has hydrated and wrapped fetch.
  await expect(async () => {
    await page.evaluate(() => void fetch(location.href, { method: "POST", headers: { "next-action": "00deadbeef" }, body: "[]" }));
    await expect(page.getByText(HELD)).toBeVisible({ timeout: 1_000 });
  }).toPass();
  // A link within the page stays a jump on the page: no load, the line stays.
  await page.evaluate(() => {
    const a = Object.assign(document.createElement("a"), { href: "#main", textContent: "Jump" });
    document.querySelector("#main")!.prepend(a);
  });
  await page.getByRole("link", { name: "Jump" }).click();
  await expect(page).toHaveURL(/#main$/);
  await expect(page.getByText(HELD)).toBeVisible();
  await page.locator('nav a[href="/rfps"]').first().click();
  await expect(page).toHaveURL(/\/rfps$/);
  await expect(page.getByText(HELD)).toHaveCount(0);
});
