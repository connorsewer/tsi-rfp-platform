import { expect, test, type Page } from "@playwright/test";
import { open } from "./every-page";

/**
 * D-653: on the As in Word paper an answer opens in place, and its Formatting bar stays on top while a long
 * answer scrolls under it: no words show above the bar, and nothing pinned covers it. Nothing is saved.
 */
async function paper(page: Page) {
  await open(page, "/rfps");
  const href = await page.locator("#main a", { hasText: "Saskatchewan" }).first().getAttribute("href");
  await open(page, `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/drafting/document`);
  await page.getByText("As in Word", { exact: true }).first().click();
}

for (const width of [1280, 400]) {
  test(`at ${width} px: the Formatting bar stays on top while the answer scrolls`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await paper(page);
    await page.getByRole("button", { name: /^Edit / }).first().click();
    const form = page.locator('form[aria-label^="Edit"]');
    const bar = form.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toBeVisible();
    await form.getByRole("textbox").first().click();
    await bar.scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 500);
    // The form's own top has scrolled away, so the bar is held by sticky.
    await expect.poll(async () => (await form.boundingBox())!.y < (await bar.boundingBox())!.y - 100).toBe(true);
    const top = await bar.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const onTop = el.contains(document.elementFromPoint(x, box.top + box.height / 2));
      // Just above the bar is the page above the form, never the answer's words.
      const above = document.elementFromPoint(x, box.top - 2);
      return { onTop, wordsAbove: !!above && el.closest("form")!.contains(above) };
    });
    expect(top).toEqual({ onTop: true, wordsAbove: false });
    await expect(form.getByRole("button", { name: /^Style: / })).toBeInViewport();
  });
}

test("words typed in an answer stay when the view switches, both ways", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await paper(page);
  await page.getByRole("button", { name: /^Edit / }).first().click();
  const box = page.locator('form[aria-label^="Edit"]').getByRole("textbox").first();
  await box.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("Typed before the switch. ");
  await page.getByText("Writing", { exact: true }).first().click();
  await expect(page.locator('form[aria-label^="Edit"]').getByRole("textbox").first()).toContainText("Typed before the switch.");
  await page.getByText("As in Word", { exact: true }).first().click();
  await expect(page.locator('form[aria-label^="Edit"]').getByRole("textbox").first()).toContainText("Typed before the switch.");
});
