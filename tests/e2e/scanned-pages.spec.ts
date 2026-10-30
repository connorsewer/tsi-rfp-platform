import { expect, test, type Page } from "@playwright/test";
import { findBreaks } from "./overflow";

/**
 * Parsing step 4: Requirements for a file read from scanned pages (seed-scans.ts). The file's line says how the pages were
 * read, each scanned row carries "Confirm words", the open row highlights the doubtful words and every number, the check is
 * held for Undo and clears the marker, and the list can't be confirmed while words are unchecked. Nothing calls a model.
 */

let url = "";
async function requirements(page: Page) {
  if (!url) {
    await page.goto("/rfps");
    const href = await page.locator("#main a", { hasText: "Lakeshore Water Authority" }).first().getAttribute("href");
    url = `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`;
  }
  await page.goto(url);
  await expect(page.getByRole("list", { name: "Requirements by file" })).toBeVisible();
}

test("the file says how its scanned pages were read, in bands with the number after", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const line = page.getByRole("list", { name: "Requirements by file" });
  await expect(line.getByText("5 of 40 pages are scans, read from the picture, some doubt (78%), 1 page doubtful; 1 page kept the scan’s own text")).toBeVisible();
  await line.getByText("1 page could not be read").click();
  await expect(line.getByText("page 7 could not be read (too faint to read)")).toBeVisible();
  await expect(line.getByRole("link", { name: "add a clearer copy" })).toBeVisible();
  await expect(line.getByRole("button", { name: "4 to confirm words" })).toBeVisible();
  await expect(page.getByText("Confirm words", { exact: true })).toHaveCount(4);
  await expect(line.getByText(/% sure/)).toHaveCount(0);
});

test("a word with a letter Signet could not read is named under the file, with what to do (D-311)", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await requirements(page);
  const line = page.getByRole("list", { name: "Requirements by file" });
  const summary = line.getByText("1 word has a letter Signet could not read", { exact: true });
  await summary.click();
  await expect(line.getByText("page 8:")).toBeVisible();
  await expect(line.getByText("Ha\uFFFDield", { exact: true })).toBeVisible();
  await expect(line.getByText("Check these words against the page. In the rows, the missing letters show as \uFFFD.")).toBeVisible();
  if (process.env.E2E_SHOTS) await line.locator("li").first().screenshot({ path: `${process.env.E2E_SHOTS}/d311-lost-letters-400.png` });
  expect(await findBreaks(page)).toEqual([]);
});

test("the Files row carries the same line under the file's name", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  await page.goto(url.replace("/requirements", "/package"));
  // The row's line is short enough for its cell; the whole sentence is its title.
  const row = page.getByText("5 of 40 pages are scans, some doubt (78%)", { exact: true });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("title", "5 of 40 pages are scans, read from the picture, some doubt (78%), 1 page doubtful; 1 page kept the scan’s own text");
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await findBreaks(page)).toEqual([]);
});

test("the open row highlights the doubtful words and every number, and the check is held for Undo", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  await page.locator("tbody tr", { hasText: "Proposers shall quote" }).click();
  const dock = page.locator("[data-dock]");
  await expect(dock.locator("mark", { hasText: "$48,500" })).toBeVisible();
  await expect(dock.locator("mark", { hasText: "first" })).toHaveCount(0);
  await expect(dock.getByText("Read from a scan: doubtful (62%). Highlighted words: check them against the page; every number is highlighted.")).toBeVisible();

  // Pressed, then taken back: nothing is written and the marker stays.
  await dock.getByRole("button", { name: "Confirm words" }).click();
  await expect(dock.getByText("Words checked against the page, under your name")).toBeVisible();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(dock.getByRole("button", { name: "Confirm words" })).toBeVisible();
  await expect(page.getByRole("button", { name: "4 to confirm words" })).toBeVisible();

  // Pressed and left, it is written and the count falls.
  await dock.getByRole("button", { name: "Confirm words" }).click();
  await expect(page.getByRole("button", { name: "3 to confirm words" })).toBeVisible({ timeout: 20_000 });
});

test("the list can't be confirmed while words are unchecked, and says so", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  await page.getByRole("button", { name: /^Confirm \d+ rows$/ }).click();
  await expect(page.getByText(/the words of \d+ rows? have not been checked against the scan/)).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`fits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await requirements(page);
    await page.locator("tbody tr", { hasText: "Provide three references" }).click();
    expect(await findBreaks(page)).toEqual([]);
  });

  test(`the Files page fits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await requirements(page);
    await page.goto(url.replace("/requirements", "/package"));
    await expect(page.getByText(/^5 of 40 pages are scans/)).toBeVisible();
    expect(await findBreaks(page)).toEqual([]);
  });
}
