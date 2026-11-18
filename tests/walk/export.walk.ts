import { expect, type Page } from "@playwright/test";
import { flow, SGI } from "./flow";

/** D-428: Export, with the fixture's RFP and one of 4,100 questions (tests/walk/seed.ts). */

async function download(page: Page, link: RegExp, ext: string) {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.getByRole("link", { name: link }).first().click()]);
  expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${ext}$`));
  expect(await file.failure()).toBeNull();
}

// The buyer's spreadsheet is not walked: the fixture keeps no workbook file, so its download is a note that says so.
flow("Export: Word and the working copy", "A file on Export does not download.", async (page) => {
  await page.goto(`/rfps/${SGI}/export`);
  await download(page, /^Download the Word document/, "docx");
  await download(page, /^Download the working copy/, "docx");
});

flow("Export: Word with 4,100 questions", "The Word document for an RFP with 4,100 questions does not download from Export.", async (page) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Walk: Statewide Receivables" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/export`);
  await download(page, /^Download the Word document/, "docx");
});
