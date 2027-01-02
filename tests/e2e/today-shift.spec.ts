import { expect, test } from "@playwright/test";

/**
 * Today's filter chips fold into a select when they would wrap, which only the browser can tell. Until then the
 * row shows its first line only, so the queue below does not jump up on load (it moved 0.15 on a phone before).
 */
for (const [label, width] of [["desktop", 1280], ["phone", 400]] as const) {
  test(`Today loads without the queue moving (${label})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(() => {
      (window as unknown as { shifted: number }).shifted = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
          if (!e.hadRecentInput) (window as unknown as { shifted: number }).shifted += e.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/today");
    await expect(page.locator('[data-slot="fit"][data-measured]').first()).toBeAttached();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => (window as unknown as { shifted: number }).shifted)).toBeLessThan(0.02);
  });
}

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

  test("each of Today's filter chips is 44 px tall to a finger", async ({ page }) => {
    await page.goto("/today");
    // The seeded row is too long for the pane, so it folds into the select once measured. A wide row brings the chips back, to stay.
    const row = page.locator('[data-slot="fit"][data-measured]').first();
    await row.evaluate((el: HTMLElement) => void (el.style.width = "9000px"));
    const chips = page.getByRole("navigation", { name: /Filter/ }).getByRole("link");
    await expect(chips.first()).toBeVisible();
    const tall = await chips.evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el, "::after").height)));
    expect(tall.length).toBeGreaterThan(1);
    for (const h of tall) expect(h).toBeGreaterThanOrEqual(44);
  });
});
