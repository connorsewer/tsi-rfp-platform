import { expect, test, type Page } from "@playwright/test";

/**
 * Upload-to-draft P2b-2 (seed-gates.ts): Start's gates card. The gates Signet suggested as met are marked in one press under
 * the person's name; the card then says who marked how many, with Undo on the same row. Gates for a person link to their
 * rows. An RFP with no gate (Harbor Transit) shows no card. SHOTS=<dir> also saves the shots Design and Connor read.
 */

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};

async function open(page: Page, rfp: string) {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: rfp }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/start`);
}

test("Start marks Signet's suggested gates in one press, says who did, and Undo puts them back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, "Bayside Water");
  await expect(page.getByRole("heading", { name: "22 requirements to check." })).toBeVisible();
  // The card, not the section around it that holds it too.
  const card = page.getByRole("region").filter({ has: page.locator("#needs-gates") }).last();
  await expect(card.getByRole("heading", { name: "Signet suggested: 20 met, 2 for a person" })).toBeVisible();
  await expect(card.getByRole("link", { name: "Show the 20" })).toHaveAttribute("href", /\/requirements\?filter=gates$/);
  await expect(card.getByRole("link", { name: /^The Contractor shall/ })).toHaveCount(2);
  await expect(card.getByRole("link", { name: /^The Contractor shall/ }).first()).toHaveAttribute("href", /\/requirements\?req=/);
  await shot(page, "start-gates-before-1280");
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/start-gates-card-before-1280.png` });

  await card.getByRole("button", { name: "Mark the 20 as met" }).click();
  await expect(card.getByRole("listitem").filter({ hasText: /^20 marked met by .+, \w{3}, \w{3} \d+\.Show the 20Undo$/ })).toBeVisible();
  await expect(card.getByRole("heading", { name: "2 gates are for a person" })).toBeVisible();
  await expect(card.getByRole("link", { name: "Show the 20" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "2 requirements to check." })).toBeVisible();
  await shot(page, "start-gates-after-1280");
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/start-gates-card-after-1280.png` });

  // The after state is read from the record, so it is there on a reload too.
  await page.reload();
  await expect(card.getByRole("listitem").filter({ hasText: /^20 marked met by .+, \w{3}, \w{3} \d+\.Show the 20Undo$/ })).toBeVisible();
  await page.setViewportSize({ width: 400, height: 860 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const undo = card.getByRole("button", { name: "Undo" });
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, "start-gates-after-400");

  await undo.click();
  await expect(card.getByRole("heading", { name: "Signet suggested: 20 met, 2 for a person" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "22 requirements to check." })).toBeVisible();
  const press = card.getByRole("button", { name: "Mark the 20 as met" });
  expect((await press.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, "start-gates-before-400");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await shot(page, "start-gates-before-dark-1280");
  await page.emulateMedia({ colorScheme: "light" });
});

test("an RFP with no gate shows no gates card", async ({ page }) => {
  await open(page, "Harbor Transit");
  await expect(page.getByRole("heading", { name: /^Signet is unsure of/ })).toBeVisible();
  await expect(page.locator("#needs-gates")).toHaveCount(0);
});
