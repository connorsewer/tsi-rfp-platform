import { expect, test, type Page } from "@playwright/test";
import { SGI } from "./every-page";

/**
 * D-463. A table pasted with merged cells keeps them, and the table bar merges the selected cells or
 * splits the merged cell the cursor is in. Nothing is saved: the edit is discarded at the end.
 * With SHOTS_DIR set, it also takes the shots for review at the viewport and theme it runs in.
 */
const BARB = `<table><tr><th colspan="3">New Hire Training Modules</th></tr>
<tr><td rowspan="2">Collection Fundamentals</td><td>Collections Overview</td><td>Overview of the industry</td></tr>
<tr><td>Compliance</td><td>Federal collection laws</td></tr></table>`;

if (process.env.SHOTS_DIR)
  test.use({ viewport: { width: Number(process.env.SHOTS_WIDTH ?? 1280), height: 900 }, colorScheme: process.env.SHOTS_THEME === "dark" ? "dark" : "light", deviceScaleFactor: 2 });

async function openEditor(page: Page) {
  // The answer list's links read the same at any width only on a wide screen; a phone opens the first answer.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: size.height });
  await page.goto(`/rfps/${SGI}/drafting`);
  const href = (await page.getByRole("link", { name: /^4\.01 / }).getAttribute("href"))!;
  await page.setViewportSize(size);
  await page.goto(href);
  const editor = page.getByRole("textbox", { name: "Answer text" });
  await expect(async () => {
    if (!(await editor.isVisible())) await page.getByRole("button", { name: "Edit answer" }).first().click({ timeout: 1_000 });
    await expect(editor).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return editor;
}

async function paste(page: Page, html: string) {
  await page.evaluate((h) => {
    const data = new DataTransfer();
    data.setData("text/html", h);
    data.setData("text/plain", "table");
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
}

async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  const vp = page.viewportSize()!;
  const theme = process.env.SHOTS_THEME ?? "light";
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${dir}/${name}-${vp.width}-${theme}.png` });
}

test("a pasted table keeps its merged cells, and the table bar merges and splits cells", async ({ page }) => {
  const editor = await openEditor(page);
  await editor.focus();
  await editor.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await paste(page, BARB);

  const table = editor.locator("table").last();
  await expect(table.locator("th[colspan='3']")).toHaveText("New Hire Training Modules");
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
