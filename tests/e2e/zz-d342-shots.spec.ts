import { expect, test } from "@playwright/test";
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const OUT = "/mnt/project-files/nikki-call-2026-10-29/d342-shots";

for (const vp of [{ w: 1280, h: 800 }, { w: 400, h: 844 }]) {
  test(`shots ${vp.w}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    await page.goto(`/rfps/${SGI}/drafting`);
    const href = await page.locator('a[href*="drafting?requirement="]').evaluateAll((as) => as.find((a) => !(a as HTMLElement).innerText.includes("no draft yet"))?.getAttribute("href") ?? null);
    const req = new URL(href!, "http://x").searchParams.get("requirement");

    // Start from the usual setting.
    await page.goto(`/rfps/${SGI}/requirements?req=${req}`);
    const line = page.getByRole("button", { name: /^In the response: / });
    await expect(line).toBeVisible();
    if ((await line.getAttribute("aria-label"))!.includes("Answer only")) {
      await line.click();
      await page.getByRole("menuitemradio", { name: "Include the question's words", exact: true }).click();
      await expect(page.getByRole("button", { name: /In the response: Question and answer/ })).toBeVisible();
    }
    await line.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/1-sheet-before-${vp.w}.png` });
    await line.click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/2-sheet-menu-${vp.w}.png` });
    await page.getByRole("menuitemradio", { name: "Do not include the question's words" }).click();
    await expect(page.getByRole("button", { name: /In the response: Answer only/ })).toBeVisible();
    await page.screenshot({ path: `${OUT}/3-sheet-after-${vp.w}.png` });

    await page.goto(`/rfps/${SGI}/drafting?requirement=${req}`);
    await expect(page.locator("#question")).toBeVisible();
    await page.screenshot({ path: `${OUT}/4-draft-after-${vp.w}.png` });
    await page.getByRole("button", { name: "More", exact: true }).filter({ visible: true }).first().click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/5-draft-more-${vp.w}.png` });
    await page.keyboard.press("Escape");

    await page.goto(`/rfps/${SGI}/drafting/document`);
    await page.getByText("As in Word", { exact: true }).click();
    await page.locator(`#q-${req}`).scrollIntoViewIfNeeded();
    await page.locator(`#q-${req}`).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/6-as-in-word-${vp.w}.png` });
    await page.getByText("Writing", { exact: true }).click();
    await page.locator(`#q-${req}`).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/7-writing-${vp.w}.png` });

    await page.goto(`/rfps/${SGI}/requirements`);
    await expect(async () => {
      await page.getByRole("button", { name: "Add question" }).filter({ visible: true }).first().click();
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2000 });
    }).toPass();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/8-add-${vp.w}.png` });
    await page.keyboard.press("Escape");
  });
}
