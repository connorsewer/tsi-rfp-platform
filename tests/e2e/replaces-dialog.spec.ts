import { expect, test } from "@playwright/test";

/**
 * D-524 (16 Nov, seed-replaces.ts): Nikki set New Jersey's first RFP PDF to "Other background" before she set its v2 to
 * "The RFP itself", so Replaces offered no earlier PDF, and the file's dialog scrolled sideways under the PDF's long name.
 * A file of the RFP may replace an earlier background file (`mayReplace`); the dialog fits its width.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("v2 set to The RFP itself is offered the first PDF though it is background, and the dialog never scrolls sideways", async ({ page }) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Eastgate Gas" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/package`);

  await page.getByRole("button", { name: "What is Request for Proposal (RFP) for Eastgate AR Collection Solution v2.pdf?" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const fits = () => dialog.locator("[data-slot=dialog-body]").evaluate((b) => b.scrollWidth <= b.clientWidth + 1);
  expect(await fits(), "the dialog never scrolls sideways under a long file name").toBe(true);

  await dialog.getByRole("combobox").first().click();
  await page.getByRole("option", { name: /^The RFP itself/ }).click();
  const replaces = dialog.getByRole("combobox").nth(1);
  await expect(replaces).toContainText("No earlier file");
  await replaces.click();
  await expect(page.getByRole("option", { name: "Request for Proposal (RFP) for Eastgate AR Collection Solution.pdf" })).toBeVisible();
  await page.getByRole("option", { name: "Request for Proposal (RFP) for Eastgate AR Collection Solution.pdf" }).click();
  expect(await fits(), "the chosen long name ends in an ellipsis inside the dialog").toBe(true);

  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /now replaces/ })).toBeVisible();
  await expect(page.getByText(/Replaced by/)).toBeVisible();
});
