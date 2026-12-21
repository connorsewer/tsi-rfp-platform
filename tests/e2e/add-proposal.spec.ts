import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, test, type Page } from "@playwright/test";

/**
 * D-533: Add a submitted proposal takes the Excel or PDF file TSI sent, as well as Word, and says
 * what it found and what it left out. `SHOTS_DIR` set keeps a picture of each step for review.
 */

async function workbook(): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Questionnaire").addRows([
    ["ID", "Question", "Response"],
    ["1", "Describe your dispute process.", "TSI logs every dispute in its system of record and answers each one within 30 days, in writing."],
    ["2", "Describe your quality program.", "Quality analysts score five calls for each agent every month, and coach on each scored call."],
  ]);
  book.addWorksheet("Pricing").addRows([
    ["ID", "Question", "Response"],
    ["1", "State your fee.", "The fee is 18 percent of every dollar recovered."],
    ["2", "State your terms.", "Invoices are paid within 30 days."],
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function pdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sections = [
    ["Escalation Path", "Escalations go to the account manager first, then to the director of client services."],
    ["Training", "New agents complete four weeks of training before their first call with a patient."],
    ["Reporting", "Monthly reports arrive on the fifth business day, with every account placed that month."],
  ];
  sections.forEach(([head, body], i) => {
    const page = doc.addPage([612, 792]);
    page.drawText(head, { x: 72, y: 700, size: 13, font: bold });
    page.drawText(body, { x: 72, y: 676, size: 11, font: regular });
    page.drawText("TSI PROPRIETARY AND CONFIDENTIAL", { x: 72, y: 40, size: 8, font: regular });
    page.drawText(String(i + 1), { x: 540, y: 40, size: 8, font: regular });
  });
  // Saved as Word saves a PDF: the info dictionary in plain text, where the day it was saved is read.
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
}

async function openDialog(page: Page) {
  await page.goto("/content");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.getByRole("button", { name: "More" }).first().click();
  await page.getByRole("menuitem", { name: "Add a submitted proposal" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a submitted proposal" });
  await expect(dialog).toBeVisible();
  // D-643: a writer's box is checked at first. These checks read files, so each adds the proposal unreviewed.
  const approve = dialog.getByRole("checkbox", { name: "Approve as sent" });
  await expect(approve).toBeChecked();
  await approve.click();
  await expect(dialog.getByText("Added unreviewed.")).toBeVisible();
  return dialog;
}

test("an Excel response adds its answers and says what it found and left out", async ({ page }) => {
  const dialog = await openDialog(page);
  await expect(dialog.getByText("The Word, Excel or PDF file TSI sent. Pricing is left out.")).toBeVisible();
  await shot(page, "1-dialog");
  await dialog.locator('input[type="file"]').setInputFiles({ name: "TSI Response to Mercy Health.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await workbook() });
  await dialog.getByLabel("Buyer").fill("Mercy Health");
  await shot(page, "2-filled");
  await dialog.getByRole("button", { name: /^Add/ }).click();
  const done = page.getByRole("dialog", { name: "Proposal added" });
  await expect(done.getByText("Found 2 questions with answers on 1 sheet. Left out: 2 pricing answers.")).toBeVisible({ timeout: 20_000 });
  await shot(page, "3-excel-added");
});

test("a PDF response is split by its headings, and the result says so", async ({ page }) => {
  const dialog = await openDialog(page);
  await dialog.locator('input[type="file"]').setInputFiles({ name: "TSI Response to Lakeside.pdf", mimeType: "application/pdf", buffer: await pdf() });
  await dialog.getByLabel("Buyer").fill("Lakeside");
  await dialog.getByRole("button", { name: /^Add/ }).click();
  const done = page.getByRole("dialog", { name: "Proposal added" });
  await expect(done.getByText("Found 3 sections, split by their headings. Left out: page headers and footers.")).toBeVisible({ timeout: 20_000 });
  await shot(page, "4-pdf-added");
});

test("an old Excel file is refused with the way out", async ({ page }) => {
  const dialog = await openDialog(page);
  await dialog.locator('input[type="file"]').setInputFiles({ name: "TSI Response.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("old") });
  await dialog.getByLabel("Buyer").fill("Mercy Health");
  await dialog.getByRole("button", { name: /^Add/ }).click();
  await expect(dialog.getByText("Save an older .doc or .xls file as .docx or .xlsx first.")).toBeVisible({ timeout: 20_000 });
  await shot(page, "5-old-type");
});
