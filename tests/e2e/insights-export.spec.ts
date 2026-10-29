import { expect, test } from "@playwright/test";

/**
 * D-327: Insights › Export asks one question and downloads an Excel file; Download with nothing chosen says so
 * instead of being disabled. A card's own Download gives that card's sheet.
 */
test("Export downloads the summary workbook, and a card's Download its own sheet", async ({ page }) => {
  await page.goto("/insights?view=team");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export Team" });
  await dialog.getByRole("button", { name: "Download" }).click();
  await expect(page.getByText("Choose what to download.")).toBeVisible();

  await dialog.getByText("Summary (Excel file)").click();
  const [summary] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download" }).click()]);
  expect(summary.suggestedFilename()).toMatch(/^Signet Insights - Team - \d{4}-\d{2}-\d{2}\.xlsx$/);
  await expect(dialog).toBeHidden();

  const [card] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download Open work by function as an Excel file" }).click()]);
  expect(card.suggestedFilename()).toMatch(/^Signet Insights - Team - Open work by function - .*\.xlsx$/);
});
