import { expect, test } from "@playwright/test";

/**
 * In Table view the header's pick-all box always shows, as List view's does: it is how a person finds that rows can be
 * picked. Row boxes still wait for a hover. toBeVisible passes at opacity 0, so this reads the opacity itself.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("in Table view the pick-all box shows without a hover", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "tsi_library_view", value: "table", url: baseURL! }]);
  await page.goto("/content", { waitUntil: "load" });
  await page.mouse.move(0, 0);
  const box = page.getByRole("table", { name: "Library entries" }).getByRole("checkbox", { name: /^Pick all .* entries shown$/ });
  await expect(box).toBeAttached();
  await expect.poll(() => box.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
});
