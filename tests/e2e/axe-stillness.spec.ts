import { expect, test } from "@playwright/test";
import { checkA11y } from "./axe";

/**
 * Axe reads colours as drawn, so a dialog read part-way through its fade fails color-contrast
 * (app.spec.ts's retention warning flaked that way, 2026-12-01). checkA11y waits for stillness; this
 * makes the fade long enough that reading too early fails every time, not one run in many.
 */
test("axe waits for a dialog to finish fading in", async ({ page }, testInfo) => {
  await page.goto("/policy?group=retention");
  await expect(page.locator("#main").getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.addStyleTag({ content: ":root { --dur-1: 1500ms !important; --dur-2: 1500ms !important; }" });
  const row = page.locator('[id="retention.review_links_days"]');
  await row.getByRole("button", { name: /^Approve/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Approve/ }).click();
  const warning = page.getByRole("alertdialog", { name: /^Delete unanswered review links after 30 days\?$/ });
  await expect(warning).toBeVisible();
  expect(Number(await warning.evaluate((e) => getComputedStyle(e).opacity)), "the warning is still fading in").toBeLessThan(1);
  await checkA11y(page, "/policy (retention warning)", testInfo);
  await warning.getByRole("button", { name: "Keep it waiting" }).click();
  await expect(warning).toBeHidden();
});
