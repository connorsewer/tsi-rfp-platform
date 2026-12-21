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
  // innerText: a phone-only part of the line (L-34) is in the page but not shown on a computer.
  await expect(registry.locator('[data-slot="table-norms"]')).toHaveText("Proof is Verified unless the row says Needs verification", { useInnerText: true });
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

test("Plan's task table shows its status on every row and the count line does not repeat it (D-449, X-33)", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await page.goto(`/rfps/${SGI}/plan`, { waitUntil: "load" });
  const card = page.getByRole("region", { name: "Proposal gaps and assignments" });
  // Status is a picker: every row says its value, so the count line says only the count and the late word.
  await expect(card.getByText(/none started|\d+ not started/)).toHaveCount(0);
  const table = card.getByRole("table");
  const pickers = table.getByRole("combobox", { name: /^Status of / }).filter({ visible: true });
  expect(await pickers.count(), "every task shows its status").toBe(await table.locator("tbody tr[data-row]").count());
  // Under the name the picker is as wide as its words, so a status is never cut.
  const cut = await pickers.evaluateAll((els) => els.filter((el) => { const v = el.querySelector<HTMLElement>('[data-slot="select-value"]'); return !!v && v.scrollWidth > v.clientWidth + 1; }).length);
  expect(cut, "no status word is cut at 400 px").toBe(0);
});
