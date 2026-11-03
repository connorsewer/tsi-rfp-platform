import { expect, test } from "@playwright/test";

/**
 * D-358 (W-28): an expert question's own changes sit in More on its head. Picking one opens its editor under the head with
 * focus in the editor, not back on More, so a keyboard user types the new value at once.
 */
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
test.use({ viewport: { width: 1280, height: 900 } });

test("More › Change due date opens the editor with focus in it, and Escape closes it", async ({ page }) => {
  await page.goto(`/rfps/${SGI}/review`, { waitUntil: "load" });
  const detail = page.locator("#sme-detail");
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Change due date" }).click();
  const form = detail.locator("form").filter({ has: page.getByText("Due by the end of") });
  await expect(form).toBeVisible();
  await expect.poll(() => form.evaluate((f) => f.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});

test("More › Change expert opens the editor with focus in it", async ({ page }) => {
  await page.goto(`/rfps/${SGI}/review`, { waitUntil: "load" });
  const detail = page.locator("#sme-detail");
  await detail.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Change expert" }).click();
  const form = detail.locator("form").filter({ has: page.getByText("Who should answer") });
  await expect(form).toBeVisible();
  await expect.poll(() => form.evaluate((f) => f.contains(document.activeElement))).toBe(true);
});
