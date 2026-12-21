import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Upload-to-draft P2 (seed-unsure.ts): Start lists the rows Signet is unsure of, one card per guess. One press marks a
 * group, "It is a question" marks one row, and each press shows what it did, by whom, with an Undo that puts the rows back
 * unsure. SHOTS=<dir> also saves the shots Design and Connor read before merge (light 1280 and 400, dark).
 */

let url = "";
async function start(page: Page) {
  if (!url) {
    await page.goto("/rfps");
    const href = await page.locator("#main a", { hasText: "Harbor Transit" }).first().getAttribute("href");
    url = `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/start`;
  }
  await page.goto(url);
  await expect(page.getByRole("heading", { name: /^Signet is unsure of/ })).toBeVisible();
}

/** The tab sits whole on a 400 px screen, at least `left` px from its edge, once the strip has scrolled it into view. */
async function whole(tab: Locator, left: number) {
  await expect(tab).toBeVisible();
  await expect
    .poll(async () => {
      const box = await tab.boundingBox();
      return !!box && box.x >= left && box.x + box.width <= 400;
    })
    .toBe(true);
}

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};

test("Start groups the unsure rows by Signet's guess, and each press has its Undo", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await start(page);
  await expect(page.getByRole("heading", { name: "Signet is unsure of 10 rows." })).toBeVisible();
  const instructions = page.getByRole("region", { name: "Signet thinks these 6 are not questions" });
  await expect(instructions.getByRole("button", { name: "Mark 6 as not questions (the 2 below included)" })).toBeVisible();
  await expect(instructions.getByRole("button", { name: "It is a question" })).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Signet thinks these 2 are headings, not questions" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Signet thinks these 2 are duties for TSI, not questions" }).getByRole("button", { name: "Mark 2 as instructions" })).toBeVisible();
  await shot(page, "start-unsure-1280");

  // One row out of the group: it becomes a question, and Undo puts it back unsure.
  await instructions.getByRole("button", { name: "It is a question" }).first().click();
  await expect(page.getByText(/^1 marked Question to answer\. By /)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Signet is unsure of 9 rows." })).toBeVisible();
  await page.locator("#main").getByRole("listitem").filter({ hasText: /^1 marked Question to answer/ }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("heading", { name: "Signet is unsure of 10 rows." })).toBeVisible();

  // The whole group in one press.
  await instructions.getByRole("button", { name: "Mark 6 as not questions (the 2 below included)" }).click();
  await expect(page.getByText(/^6 marked Instruction\. By /)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Signet is unsure of 4 rows." })).toBeVisible();
  await shot(page, "start-unsure-after-press-1280");
  await page.locator("#main").getByRole("listitem").filter({ hasText: /^6 marked Instruction/ }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("heading", { name: "Signet is unsure of 10 rows." })).toBeVisible();
});

test("in Lite, on a phone, each group's press stays a 44 px button within two lines", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await start(page);
  // Lite is the signed-in person's own setting: this test turns it on and always leaves it on Full for the specs after it.
  await page.getByRole("button", { name: "More for this RFP" }).click();
  await page.getByRole("menuitem", { name: "Use Lite" }).click();
  const lite = page.getByRole("navigation", { name: "RFP", exact: true });
  try {
    await expect(lite).toBeVisible();
    await expect(lite.getByRole("link", { name: "Start" })).toHaveAttribute("aria-current", "page");
    // P2b: one number, on the Start tab and in Start's title.
    const startTab = page.locator('[data-lite-tab="start"]');
    await expect(startTab).toHaveText("Start11");
    await expect(page.getByRole("heading", { name: "11 to check or send: 10 unsure rows, 1 buyer question." })).toBeVisible();
    // The buyer card links to Buyer Q&A and never sends from Start.
    const buyer = page.getByRole("region", { name: "1 question for the buyer is ready to send" });
    await expect(buyer).toBeVisible();
    await expect(buyer.getByRole("link", { name: "Open Buyer Q&A" })).toHaveAttribute("href", /\/qa$/);
    await expect(buyer.getByRole("button")).toHaveCount(0);
    await expect(buyer).toContainText("The buyer has answered 1 question already.");
    await shot(page, "lite-start-unsure-1280");
    if (process.env.SHOTS) await buyer.screenshot({ path: `${process.env.SHOTS}/lite-start-buyer-card-1280.png` });
    await page.setViewportSize({ width: 400, height: 860 });
    const press = page.getByRole("button", { name: "Mark 6 as not questions (the 2 below included)" });
    const box = (await press.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeLessThanOrEqual(64);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The tab on screen sits whole inside the strip, at least one gutter from the edge (Design MUST on #1120).
    await page.reload();
    await whole(startTab, 16);
    await shot(page, "lite-start-unsure-400");
    if (process.env.SHOTS) await buyer.screenshot({ path: `${process.env.SHOTS}/lite-start-buyer-card-400.png` });
    // The last tab of the path scrolls whole into view too.
    await page.goto(url.replace(/\/start$/, "/export"));
    await whole(page.locator('[data-lite-tab="send"]'), 0);
    await start(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 1280, height: 900 });
    // The theme fades in; the shot waits until no transition is running.
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot(page, "lite-start-unsure-dark-1280");
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Mark 6 as not questions (the 2 below included)" }).click();
    await expect(page.getByText(/^6 marked Instruction\. By /)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Signet is unsure of 4 rows." })).toBeVisible();
    await expect(startTab).toHaveText("Start5");
    await expect(page.getByRole("heading", { name: "5 to check or send: 4 unsure rows, 1 buyer question." })).toBeVisible();
    await expect(page.locator("#main").getByRole("link", { name: "Show the 6" })).toBeVisible();
    await expect(lite.getByRole("link", { name: "Start" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).not.toContainText("Start Start");
    await shot(page, "lite-start-after-press-1280");
    await page.locator("#main").getByRole("listitem").filter({ hasText: /^6 marked Instruction/ }).getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("heading", { name: "Signet is unsure of 10 rows." })).toBeVisible();
    await expect(startTab).toHaveText("Start11");
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
    if (await lite.isVisible()) {
      await page.getByRole("button", { name: /^Use Full/ }).click();
      await expect(page.getByRole("navigation", { name: "Stages" })).toBeVisible();
    }
  }
});
