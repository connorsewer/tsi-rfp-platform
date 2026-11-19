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
