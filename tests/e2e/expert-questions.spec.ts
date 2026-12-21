import { expect, test } from "@playwright/test";

/**
 * D-358 (W-28): an expert question's own changes sit in More on its head. Picking one opens its editor under the head with
 * focus in the editor, not back on More, so a keyboard user types the new value at once.
 */
const BID = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
test.use({ viewport: { width: 1280, height: 900 } });

test("More › Change due date opens the editor with focus in it, and Escape closes it", async ({ page }) => {
  await page.goto(`/rfps/${BID}/review`, { waitUntil: "load" });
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

test("Escape pressed while the More menu is still closing closes the due date editor", async ({ page }) => {
  // The pick closes the menu at once, but its popup stays in the page for a frame, marked as leaving. A key in that frame
  // belongs to the editor that has focus, not to the leaving menu. The key goes in from the page, so it lands inside that frame.
  await page.goto(`/rfps/${BID}/review`, { waitUntil: "load" });
  const detail = page.locator("#sme-detail");
  await detail.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "Change due date" })).toBeVisible();
  await page.evaluate(async () => {
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) => el.textContent?.includes("Change due date"));
    item?.click();
    await Promise.resolve();
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  });
  await expect(detail.locator("form").filter({ has: page.getByText("Due by the end of") })).toHaveCount(0);
});

test("More › Change expert opens the editor with focus in it", async ({ page }) => {
  await page.goto(`/rfps/${BID}/review`, { waitUntil: "load" });
  const detail = page.locator("#sme-detail");
  await detail.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Change expert" }).click();
  const form = detail.locator("form").filter({ has: page.getByText("Who should answer") });
  await expect(form).toBeVisible();
  await expect.poll(() => form.evaluate((f) => f.contains(document.activeElement))).toBe(true);
});
