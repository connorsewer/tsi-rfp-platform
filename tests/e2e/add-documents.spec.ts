import { expect, test, type Page } from "@playwright/test";

/**
 * D-639: Add a document takes several files in one press, one row each, filled from the team's file names
 * ("Resume - BPO - Jane Doe"); a file the library cannot take never stops the rest, and one Undo takes back the press.
 * `SHOTS_DIR` set keeps a picture of each step for review.
 */

async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
}

const text = (name: string, body: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(body) });

test("three files in one press: two added, one refused, and Undo takes the two back out", async ({ page }) => {
  const stamp = Date.now();
  await page.goto("/content");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.getByRole("button", { name: "More" }).first().click();
  await page.getByRole("menuitem", { name: "Add a document" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a document" });
  await expect(dialog).toBeVisible();
  await shot(page, "1-empty");

  await dialog.locator('input[type="file"]').setInputFiles([
    text("Resume - BPO - Avery Quill.txt", `Avery Quill. Senior customer service representative. ${stamp}`),
    text("Resume - DebtNext - Rowan Pike.txt", `Rowan Pike. Implementation lead. ${stamp}`),
  ]);
  await dialog.locator('input[type="file"]').setInputFiles([{ name: "setup.exe", mimeType: "application/octet-stream", buffer: Buffer.from("x") }]);
  const rows = dialog.getByRole("list", { name: "Files to add" }).getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByLabel("Person")).toHaveValue("Avery Quill");
  await expect(rows.nth(1).getByLabel("Person")).toHaveValue("Rowan Pike");
  await expect(rows.nth(2)).toContainText("cannot go in the library");
  await shot(page, "2-rows");

  await dialog.getByRole("button", { name: "Add 2 documents" }).click();
  // The refused file was never one the press could add, so the press is done and the dialog closes.
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Added 2 documents to the library as unreviewed." });
  await expect(toast).toBeVisible();
  await expect(dialog).toBeHidden();
  await shot(page, "3-added");

  // One Undo takes back the whole press.
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Took 2 documents back out of the library." })).toBeVisible();
  await shot(page, "4-undone");

  // So the same files go in again, as new.
  await page.getByRole("button", { name: "More" }).first().click();
  await page.getByRole("menuitem", { name: "Add a document" }).click();
  await dialog.locator('input[type="file"]').setInputFiles([
    text("Resume - BPO - Avery Quill.txt", `Avery Quill. Senior customer service representative. ${stamp}`),
    text("Resume - DebtNext - Rowan Pike.txt", `Rowan Pike. Implementation lead. ${stamp}`),
  ]);
  await dialog.getByRole("button", { name: "Add 2 documents" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Added 2 documents to the library as unreviewed." })).toBeVisible();
  await expect(dialog).toBeHidden();
});
