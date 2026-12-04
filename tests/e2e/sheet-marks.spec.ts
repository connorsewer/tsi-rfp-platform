import { expect, test, type Page } from "@playwright/test";

/**
 * D-451 (seed-marks.ts): the X a person chooses for a row in the buyer's spreadsheet. A segmented radio group with nothing
 * chosen until a person chooses; arrow keys move between the three parts and choose as they move (a radio group's own
 * keys); each choice saves at once, and Undo on its notice is the only way a mark comes off. Nothing calls a model.
 */
let url = "";
/** Opens one row and waits until the open question is that row, so a mark never lands on the row that was open before. */
async function openRow(page: Page, number: string) {
  const start = new RegExp(`^${number.replace(".", "\\.")}`);
  await page.getByRole("button", { name: start }).or(page.getByRole("link", { name: start })).first().click();
  await expect(page.getByRole("article").getByText(number, { exact: true })).toBeVisible();
}
async function open(page: Page) {
  if (!url) {
    await page.goto("/rfps");
    const href = await page.locator("#main a", { hasText: "Northfield Gas" }).first().getAttribute("href");
    url = `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/drafting`;
  }
  await page.goto(url);
  await openRow(page, "B-13");
  const marks = page.getByRole("radiogroup", { name: "Mark in the buyer's spreadsheet" });
  await expect(marks).toBeVisible();
  return marks;
}

test.use({ viewport: { width: 1280, height: 900 } });

test("nothing is chosen until a person chooses, and arrow keys move between Yes partly, Yes fully and No", async ({ page }) => {
  const marks = await open(page);
  for (const name of ["Yes, partly", "Yes, fully", "No"]) await expect(marks.getByRole("radio", { name })).not.toBeChecked();
  await expect(page.getByText("Not marked yet")).toBeVisible();

  await marks.getByRole("radio", { name: "Yes, partly" }).click();
  await expect(marks.getByRole("radio", { name: "Yes, partly" })).toBeChecked();
  await expect(page.getByText(/is marked Yes, partly in the buyer's spreadsheet/)).toBeVisible();

  await page.keyboard.press("ArrowRight");
  await expect(marks.getByRole("radio", { name: "Yes, fully" })).toBeChecked();
  await expect(marks.getByRole("radio", { name: "Yes, fully" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(marks.getByRole("radio", { name: "No" })).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(marks.getByRole("radio", { name: "Yes, fully" })).toBeChecked();

  // The last press is the last word, after a reload too.
  // Saves go one after another; the third notice is the last save's.
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /is marked Yes, fully in the buyer's spreadsheet/ })).toHaveCount(2);
  await page.reload();
  const again = page.getByRole("radiogroup", { name: "Mark in the buyer's spreadsheet" });
  await expect(again.getByRole("radio", { name: "Yes, fully" })).toBeChecked();
  await expect(page.getByText(/chose this, /)).toBeVisible();
});

test("the cost column's own header names its choice, and Undo takes the answer back off", async ({ page }) => {
  await open(page);
  const cost = page.getByRole("radiogroup", { name: "ADDITIONAL COST" });
  await expect(cost).toBeVisible();
  await cost.getByRole("radio", { name: "No" }).click();
  await expect(cost.getByRole("radio", { name: "No" })).toBeChecked();
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "says No for ADDITIONAL COST" });
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(cost.getByRole("radio", { name: "No" })).not.toBeChecked();
  await expect(cost.getByRole("radio", { name: "Yes" })).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "ADDITIONAL COST" }).getByRole("radio", { name: "No" })).not.toBeChecked();
});

test("Export's check list counts the rows with no mark and the marked rows with no cost answer, without blocking", async ({ page }) => {
  await open(page);
  await page.goto(url.replace(/\/drafting$/, "/export"));
  // B-12 has no mark; B-13 is marked Yes, fully with its cost taken back off (the tests above).
  await expect(page.getByText("1 row in the buyer's spreadsheet has no mark. A row with no mark goes out with its mark cells empty.")).toBeVisible();
  await expect(page.getByText("1 row has a mark but no additional cost answer. An empty answer leaves that cell empty.")).toBeVisible();
  // Not blocking: the download is still offered.
  await expect(page.getByText("Download .xlsx", { exact: true })).toBeVisible();
});

test("a mark in one cell offers the buyer's list words, in the list's order (D-593)", async ({ page }) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Westbrook Health" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/drafting`);
  await openRow(page, "0.03");
  const marks = page.getByRole("radiogroup", { name: "Mark in the buyer's spreadsheet" });
  await expect(marks.getByRole("radio")).toHaveText(["Fully Compliant", "Partially Compliant", "Non-Compliant"]);
  await marks.getByRole("radio", { name: "Partially Compliant" }).click();
  await expect(marks.getByRole("radio", { name: "Partially Compliant" })).toBeChecked();
  await expect(page.getByText(/is marked Partially Compliant in the buyer's spreadsheet/)).toBeVisible();
});

test("marks changed in a working copy wait on its page until a person uses them, with Undo (D-593)", async ({ page }) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Westbrook Health" }).first().getAttribute("href");
  const rfp = /\/rfps\/([^/?#]+)/.exec(href ?? "")![1];
  await page.goto(`/rfps/${rfp}/export`);
  await page.getByRole("link", { name: "2 marks in the file" }).click();
  const card = page.getByRole("region", { name: "Marks in the file" });
  await expect(card.getByText("The file says Fully Compliant. Signet has no mark yet.")).toBeVisible();
  await card.getByRole("button", { name: "Use this mark" }).first().click();
  await expect(card.getByText("Marked Fully Compliant.")).toBeVisible();
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "0.04 is marked Fully Compliant." });
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByText("The file says Fully Compliant. Signet has no mark yet.")).toBeVisible();
  await card.getByRole("button", { name: "Use all 2" }).click();
  await expect(card.getByText("Marked Partially Compliant.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Use this mark" })).toHaveCount(0);
  // The shared Undo puts back each row's earlier mark: neither row had one, so both are offered again.
  await page.locator("[data-sonner-toast]").filter({ hasText: "2 marks used from the file." }).getByRole("button", { name: "Undo" }).click();
  await expect(card.getByRole("button", { name: "Use this mark" })).toHaveCount(2);
});

test("Signet's suggested mark waits under the mark until a person presses Use this, with Undo (D-593)", async ({ page }) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Westbrook Health" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/drafting`);
  await openRow(page, "0.06");
  const marks = page.getByRole("radiogroup", { name: "Mark in the buyer's spreadsheet" });
  await expect(page.getByText("Signet suggests Partially Compliant")).toBeVisible();
  await expect(marks.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Use this mark", exact: true }).click();
  await expect(marks.getByRole("radio", { name: "Partially Compliant" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Use this mark", exact: true })).toHaveCount(0);
  await page.locator("[data-sonner-toast]").filter({ hasText: "0.06 is marked Partially Compliant" }).getByRole("button", { name: "Undo" }).click();
  await expect(marks.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use this mark", exact: true })).toBeVisible();
});
