import { expect, test, type Page } from "@playwright/test";
import { open } from "./every-page";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * Upload-to-draft P3 (board 4): Draft opens on Needs you. seed-held.ts gives an RFP two answer changes and one best
 * guess, so Needs you has a focus card with a waiting block and other rows. Acts run as the second super admin.
 * SHOTS=<dir> saves the Needs you and All shots at 1280 and 400, light and dark.
 */
test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ storageState: JOANNA });

async function draft(page: Page, query = "") {
  await open(page, "/rfps");
  await page.getByRole("link", { name: /Held Undo Water District/ }).first().click();
  await page.waitForURL(/\/rfps\/[^/]+/);
  const rfp = new URL(page.url()).pathname.split("/")[2];
  await open(page, `/rfps/${rfp}/drafting/document${query}`);
  return rfp;
}
const filter = (page: Page) => page.getByRole("group", { name: "Show" });
const pressed = (page: Page, name: string) => expect(filter(page).getByRole("button", { name: new RegExp(`^${name},`) })).toHaveAttribute("aria-pressed", "true");
const press = (page: Page, name: string) => filter(page).getByRole("button", { name: new RegExp(`^${name},`) }).click();
const card = (page: Page) => page.getByRole("region", { name: /of \d+ that need you/ });
const count = async (page: Page, name: string) => Number(((await filter(page).getByRole("button", { name: new RegExp(`^${name},`) }).getAttribute("aria-label")) ?? "").replace(/\D+/g, ""));

for (const width of [1280, 400]) {
  test(`at ${width} px: Draft opens on Needs you with one open answer, one dark button, and counts that add up`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await draft(page);
    await pressed(page, "Needs you");
    await expect(card(page)).toHaveCount(1);
    const [needs, all, approved] = [await count(page, "Needs you"), await count(page, "All"), await count(page, "Approved")];
    expect(needs).toBeGreaterThan(0);
    expect(needs + approved).toBeLessThanOrEqual(all);
    // Design: exactly one dark (primary) button on the card.
    await expect(card(page).locator("button[data-variant=default], a[data-variant=default]")).toHaveCount(1);
    // No sideways scroll.
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
    if (process.env.SHOTS) {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.screenshot({ path: `${process.env.SHOTS}/draft-needs-you-${width}${scheme === "dark" ? "-dark" : ""}.png`, fullPage: true });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await press(page, "All");
      await page.waitForURL(/show=all/);
      await page.screenshot({ path: `${process.env.SHOTS}/draft-all-${width}.png`, fullPage: false });
    }
    void info;
  });
}

test("J and K walk Needs you, a row opens as the card, and a link to any answer opens it", async ({ page }) => {
  await draft(page);
  const first = await card(page).getAttribute("aria-label");
  await page.locator("body").press("j");
  await expect(card(page)).not.toHaveAttribute("aria-label", first!);
  await page.locator("body").press("k");
  await expect(card(page)).toHaveAttribute("aria-label", first!);
  const row = page.getByRole("list", { name: "Other answers that need you" }).getByRole("link").first();
  const label = (await row.innerText()).split("\n")[1] ?? "";
  await row.click();
  await expect(card(page)).toContainText(label.split(" ")[0]);
});

test("All shows the whole document, and Approved and Needs you switch back", async ({ page }) => {
  await draft(page, "?show=all");
  await pressed(page, "All");
  await expect(card(page)).toHaveCount(0);
  await press(page, "Needs you");
  await expect(card(page)).toHaveCount(1);
});

test("the keys line is hidden on a touch screen", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: JOANNA, hasTouch: true, isMobile: true, viewport: { width: 400, height: 900 } });
  const page = await ctx.newPage();
  await draft(page);
  await expect(page.getByText(/^Keys:/)).toBeHidden();
  await ctx.close();
});

async function needsElectric(page: Page) {
  await open(page, "/rfps");
  await page.getByRole("link", { name: /Needs You Electric/ }).first().click();
  await page.waitForURL(/\/rfps\/[^/]+/);
  const rfp = new URL(page.url()).pathname.split("/")[2];
  await open(page, `/rfps/${rfp}/drafting/document`);
  return rfp;
}

// Design: one dark button on the card in every state. seed-held.ts gives Change waiting and Best guess; seed-needs.ts the other four.
test("the open answer has exactly one dark button in every Needs you state", async ({ page }) => {
  const seen: string[] = [];
  for (const go of [draft, needsElectric]) {
    await go(page);
    const rows = await page.getByRole("list", { name: "Other answers that need you" }).getByRole("link").count();
    for (let i = 0; i <= rows; i++) {
      const state = (await card(page).locator("p").first().innerText()).split("\n").join(" ");
      seen.push(state);
      await expect(card(page).locator("[data-variant=default]"), state).toHaveCount(1);
      if (i < rows) {
        const before = await card(page).getAttribute("aria-label");
        await page.locator("body").press("j");
        await expect(card(page)).not.toHaveAttribute("aria-label", before!);
      }
    }
  }
  for (const word of ["Change waiting", "Best guess", "To confirm", "Question changed", "Library", "Not drafted"]) expect(seen.join(" | ")).toContain(word);
});

// Code MUST 4: A is the approve path of the card's own button, in the same state. The checks have not read N-1's words,
// so the button is Check and approve, and the key help names A the same. (Pressing it would queue the checks.)
test("A on the open answer names the same approval as its button", async ({ page }) => {
  await needsElectric(page);
  await expect(card(page).getByRole("button", { name: /^Check and approve/ })).toBeVisible();
  await page.locator("body").press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  // Two keys name it, one action: ⌘↵ and A.
  await expect(help.getByText("Check and approve the answer")).toHaveCount(2);
  await expect(help.getByText("Next answer that needs you")).toBeVisible();
});
