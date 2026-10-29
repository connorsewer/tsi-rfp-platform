import { expect, test } from "@playwright/test";

/**
 * D-332 pick 6: a table says its usual value once, in one plain line over the rows, on a computer as on a phone (X-22);
 * a mark column is as wide as its chip, so a chip is never cut (L-15); and the To review list leaves its usual
 * "Unreviewed" unsaid on the rows, because the count line says it once (L-18).
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("on a computer, Facts says its usual Proof over the rows and no chip is cut", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  const registry = page.getByRole("table", { name: "Facts registry" });
  await expect(registry.locator('[data-slot="table-norms"]')).toHaveText("Proof is Verified unless the row says Needs verification");
  await expect(registry.locator('[data-slot="table-norms"]')).toBeVisible();
  const chips = registry.locator("tbody tr").getByText("Needs verification", { exact: true });
  await expect(chips.first()).toBeVisible();
  for (const chip of await chips.all()) {
    const cut = await chip.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, "a Proof chip is shown whole").toBe(false);
  }
});

test("To review marks only In review and Stale; the count line says how many are unreviewed", async ({ page }) => {
  await page.goto("/content/review", { waitUntil: "load" });
  const list = page.locator('[aria-label="Review queue"]');
  await expect(list.getByText(/\d+ not reviewed yet/).first()).toBeVisible();
  const rows = list.locator("ol li a");
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasText: /Unreviewed/ })).toHaveCount(0);
});

test("To review's Most used view says its own not-reviewed count too", async ({ page }) => {
  await page.goto("/content/review?v=used", { waitUntil: "load" });
  const list = page.locator('[aria-label="Review queue"]');
  const rows = list.locator("ol li a");
  await expect(rows.first()).toBeVisible();
  await expect(list.getByText(/\d+ not reviewed yet/).first()).toBeVisible();
  await expect(rows.filter({ hasText: /Unreviewed/ })).toHaveCount(0);
});
