import { expect, test } from "@playwright/test";

const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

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
  await expect(list.getByText(/\d+ unreviewed/).first()).toBeVisible();
  const rows = list.locator("ol li a");
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasText: /Unreviewed/ })).toHaveCount(0);
});

test("To review's Most used view says its own not-reviewed count too", async ({ page }) => {
  await page.goto("/content/review?v=used", { waitUntil: "load" });
  const list = page.locator('[aria-label="Review queue"]');
  const rows = list.locator("ol li a");
  await expect(rows.first()).toBeVisible();
  await expect(list.getByText(/\d+ unreviewed/).first()).toBeVisible();
  await expect(rows.filter({ hasText: /Unreviewed/ })).toHaveCount(0);
});

test("Plan's task table says its usual status once in the count line, and a different status fits whole at 400 px (D-394, E-35)", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await page.goto(`/rfps/${SGI}/plan`, { waitUntil: "load" });
  const card = page.getByRole("region", { name: "Proposal gaps and assignments" });
  await expect(card.getByText(/none started|\d+ not started/).first()).toBeVisible();
  const table = card.getByRole("table");
  // The usual status is said once: those rows' pickers show no word, but a screen reader still hears it.
  await expect(table.locator('tbody [data-slot="table-norm"]').first()).toHaveClass(/sr-only/);
  // A status that differs fits whole: the picker's value area is as wide as the longest pill the list offers. Nothing is changed.
  const first = table.getByRole("combobox", { name: /^Status of / }).first();
  const room = await first.locator('[data-slot="select-value"]').evaluate((el) => el.getBoundingClientRect().width);
  await first.click();
  const widths = await page.getByRole("option").evaluateAll((els) => els.map((el) => (el.querySelector('span') as HTMLElement | null)?.scrollWidth ?? 0));
  await page.keyboard.press("Escape");
  expect(Math.max(...widths), "the longest status word fits the picker").toBeLessThanOrEqual(Math.ceil(room) + 1);
});
