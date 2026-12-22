import { expect, type Page } from "@playwright/test";

const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** D-463. A training table, as a web page or Word puts it on the clipboard: a title across the header row, a module two rows tall. */
export const TRAINING = `<table><tr><th colspan="3">New Hire Training Modules</th></tr>
<tr><td rowspan="2">Collection Fundamentals</td><td>Collections Overview</td><td>Overview of the industry</td></tr>
<tr><td>Compliance</td><td>Federal collection laws</td></tr></table>`;

/** Edit answer on 4.01, the fixture's drafted answer; nothing is saved. */
export async function openEditor(page: Page) {
  // The answer list's links read the same at any width only on a wide screen; a phone opens the first answer.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: size.height });
  await page.goto(`/rfps/${RFP}/drafting`);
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

/** Pastes HTML where the cursor is, as a clipboard paste does. */
export async function paste(page: Page, html: string) {
  await page.evaluate((h) => {
    const data = new DataTransfer();
    data.setData("text/html", h);
    data.setData("text/plain", "table");
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
}

/** Opens Edit answer and pastes the training table on a new line at the end; gives the table. */
export async function pasteTraining(page: Page) {
  const editor = await openEditor(page);
  await editor.focus();
  await editor.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await paste(page, TRAINING);
  const table = editor.locator("table").last();
  await expect(table.locator("th[colspan='3']")).toHaveText("New Hire Training Modules");
  return table;
}
