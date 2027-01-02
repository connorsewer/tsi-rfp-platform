import { expect, test, type Page } from "@playwright/test";
import { paste, pasteTraining } from "./answer-table";

/**
 * D-463. A table pasted with merged cells keeps them, and the table bar merges the selected cells or
 * splits the merged cell the cursor is in. Nothing is saved: the edit is discarded at the end.
 * With SHOTS_DIR set, it also takes the shots for review at the viewport and theme it runs in.
 */
if (process.env.SHOTS_DIR)
  test.use({ viewport: { width: Number(process.env.SHOTS_WIDTH ?? 1280), height: 900 }, colorScheme: process.env.SHOTS_THEME === "dark" ? "dark" : "light", deviceScaleFactor: 2, ...(Number(process.env.SHOTS_WIDTH) <= 400 ? { hasTouch: true, isMobile: true } : {}) });

async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  const vp = page.viewportSize()!;
  const theme = process.env.SHOTS_THEME ?? "light";
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${dir}/${name}-${vp.width}-${theme}.png`, animations: "disabled" });
}

test("a pasted table keeps its merged cells, and the table bar merges and splits cells", async ({ page }) => {
  const table = await pasteTraining(page);
  await expect(table.locator("td[rowspan='2']")).toHaveText("Collection Fundamentals");

  // In a merged cell the button splits it.
  await table.locator("td[rowspan='2']").click();
  const split = page.getByRole("toolbar", { name: "Table" }).getByRole("button", { name: "Split cell" });
  await expect(split).toBeVisible();
  await table.locator("td[rowspan='2']").scrollIntoViewIfNeeded();
  await shot(page, "1-pasted");
  await split.click();
  await expect(table.locator("td[rowspan='2']")).toHaveCount(0);

  // Two cells selected (click, then Shift and click): the button merges them.
  await table.locator("td", { hasText: "Collections Overview" }).click();
  await table.locator("td", { hasText: "Compliance" }).click({ modifiers: ["Shift"] });
  const merge = page.getByRole("toolbar", { name: "Table" }).getByRole("button", { name: "Merge cells" });
  await merge.hover();
  await shot(page, "2-selected");
  await merge.click();
  await expect(table.locator("td[rowspan='2']")).toContainText("Collections Overview");
  await expect(page.getByText("Cells merged. The words from each cell stay, one after the other.")).toBeVisible();
  // The same button now names the other act, in its label and its tip.
  await table.locator("td[rowspan='2']").click();
  await expect(page.getByRole("toolbar", { name: "Table" }).getByRole("button", { name: "Split cell" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Table" }).getByRole("button", { name: "Merge cells" })).toHaveCount(0);
  await shot(page, "3-merged");

  // With one cell, it says how to choose cells; across the header row and the body, why not.
  await table.locator("td", { hasText: "Federal collection laws" }).click();
  await merge.click();
  await expect(page.getByText("Drag across the cells you want to merge, then press Merge cells.")).toBeVisible();
  await table.locator("th").first().click();
  await table.locator("td", { hasText: "Federal collection laws" }).click({ modifiers: ["Shift"] });
  await merge.click();
  await expect(page.getByText("Merge cells in the header row or in the rows under it, not both.")).toBeVisible();
  await shot(page, "4-refused");
});

test("headings, styled lines and a list pasted into a cell come in one line each", async ({ page }) => {
  const table = await pasteTraining(page);
  for (const [words, html, lines] of [
    ["Collections Overview", "<h2>Quarter one</h2><h2>Recovery rate</h2>", ["Quarter one", "Recovery rate"]],
    ["Compliance", `<p data-style="lead">95%</p><p data-style="lead">Right party contact</p>`, ["95%", "Right party contact"]],
    ["Federal collection laws", "<ul><li>Intake</li><li>Review</li></ul>", ["Intake", "Review"]],
  ] as const) {
    const cell = table.locator("td", { hasText: words });
    await cell.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await paste(page, html);
    await expect(cell.locator("p")).toHaveText([words, ...lines]);
  }
  await expect(table.locator("tr")).toHaveCount(3);
});
