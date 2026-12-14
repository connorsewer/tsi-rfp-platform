import { expect, type Page } from "@playwright/test";
import { flow, pressUntil, SGI } from "./flow";

/** D-428: Requirements, walked with odd input. */

async function requirements(page: Page) {
  await page.goto(`/rfps/${SGI}/requirements`);
  await expect(page.getByRole("table", { name: "Requirements" })).toBeVisible();
}

async function rowMenu(page: Page, no: string, item: string) {
  await pressUntil(
    () => page.getByRole("button", { name: `More for ${no}`, exact: true }).click({ timeout: 2_000 }),
    () => expect(page.getByRole("menuitem", { name: item })).toBeVisible({ timeout: 2_000 }),
  );
  await page.getByRole("menuitem", { name: item }).click();
}

flow("Requirements: Split a row, then Join it again", "After Split on Requirements, the second part is not directly under the first, or Join does not put the words back.", async (page) => {
  await requirements(page);
  // 1.01 holds two sentences: a requirement, then a question.
  const first = "The proponent must have a minimum of 5 years of experience as a debt collection service provider in Canada.";
  const second = "Provide an overview of the different types of services you provide.";
  await rowMenu(page, "1.01", "Split…");
  const split = page.getByRole("dialog", { name: "Split 1.01 in two" });
  await split.getByRole("button", { name: "Provide", exact: true }).click();
  await split.getByRole("button", { name: "Split", exact: true }).click();
  await expect(split).toBeHidden();
  const rows = page.locator("tbody tr");
  const at = rows.filter({ hasText: first }).first();
  await expect(at).not.toContainText(second);
  // The second part comes right after the first, where the words were.
  await expect(page.locator("tbody tr", { hasText: first }).first().locator("xpath=following-sibling::tr[1]")).toContainText(second);

  await rowMenu(page, "1.01", "Join with next…");
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page.locator("tbody tr", { hasText: `${first} ${second}` })).toHaveCount(1);
});

flow("Requirements: Add a row under a row on a list with no headings", "After Add below on a list with no headings, the new row is not right under the row it was added below.", async (page) => {
  await requirements(page);
  await page.getByRole("link", { name: "1.03", exact: true }).click();
  const detail = page.getByRole("region", { name: "1.03 detail" });
  await detail.getByRole("button", { name: "Add below", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Add below 1.03" });
  const words = "D-429 walk: a row added below 1.03.";
  await sheet.getByRole("textbox", { name: "The heading, as the RFP words it" }).fill(words);
  await sheet.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: "Instruction" }).click();
  await sheet.getByRole("button", { name: /^Add / }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  // D-429: it reads right under 1.03, and stays there after a reload.
  for (const again of [false, true]) {
    if (again) await page.reload();
    await expect(page.locator("tbody tr", { hasText: "1.03" }).first().locator("xpath=following-sibling::tr[1]")).toContainText(words);
  }
});

flow("Requirements: Move a numbered row to the top", "After More, Move…, Top of the list, the row does not stay at the top of Requirements.", async (page) => {
  await requirements(page);
  await page.getByRole("checkbox", { name: "Select 2.01", exact: true }).click();
  // D-582: Move… is under the selection bar's More and opens a dialog.
  await page.getByRole("toolbar", { name: "Change the selected requirements" }).getByRole("button", { name: "More for 1" }).click();
  await page.getByRole("menuitem", { name: "Move…" }).click();
  const dialog = page.getByRole("dialog", { name: /^Move / });
  await dialog.getByRole("option", { name: "Top of the list" }).click();
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  // D-429: the list reads the stored order, so 2.01 stays first, also after a reload.
  for (const again of [false, true]) {
    if (again) await page.reload();
    await expect(page.locator("tbody tr").first()).toContainText("2.01");
  }
});

flow("Requirements: a row edited to 5,000 characters, with emoji and right-to-left words", "Editing a row on Requirements to long text with emoji or right-to-left words fails, or the words come back changed.", async (page) => {
  await requirements(page);
  await page.getByRole("link", { name: "1.05", exact: true }).click();
  const detail = page.getByRole("region", { name: "1.05 detail" });
  await detail.getByRole("button", { name: "Edit", exact: true }).click();
  const words = `Customer Communication ✅ — שלום עולם. ${"Every message keeps the person's consent on record. ".repeat(100)}`.slice(0, 5_000).trim();
  const sheet = page.getByRole("dialog", { name: "Correct this question" });
  await sheet.getByRole("textbox", { name: "What the RFP asks" }).fill(words);
  await sheet.getByRole("button", { name: "Save question" }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await expect(page.locator("tbody tr", { hasText: "Customer Communication ✅ — שלום עולם." })).toHaveCount(1, { timeout: 20_000 });
  await page.reload();
  await expect(page.locator("tbody tr", { hasText: "Customer Communication ✅ — שלום עולם." })).toHaveCount(1);
});
