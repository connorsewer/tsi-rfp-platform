import { expect, test } from "@playwright/test";

/**
 * D-327: the Insights filter row. A choice goes into the URL, the page says what Period leaves alone, and a filter
 * nothing matches says so with the way back. A value the page does not know reads as no filter.
 */
test("Period and Company filter Leadership through the URL, and an empty result says so", async ({ page }) => {
  await page.goto("/insights?view=leadership");
  await page.getByRole("button", { name: /^Period/ }).click();
  await page.getByRole("menuitemradio", { name: "Last 12 months" }).click();
  await expect(page).toHaveURL(/period=12m/);
  // The facet menu stays open after a pick, as every list's does; Escape closes it.
  await page.keyboard.press("Escape");
  await expect(page.getByText("Period changes only how bids turned out. Open work is always shown as of today.")).toBeVisible();
  await expect(page.getByText(/12 months before: /).first()).toBeVisible();

  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/period=/);

  await page.goto("/insights?view=leadership&company=VETVANTAGE");
  await expect(page.getByText("No RFPs match these filters.")).toBeVisible();

  await page.goto("/insights?view=team&period=week&company=ACME");
  await expect(page.getByRole("heading", { name: "Team" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Clear filters" })).toHaveCount(0);
});
