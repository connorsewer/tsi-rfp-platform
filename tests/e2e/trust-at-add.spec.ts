import { expect, test, type Page } from "@playwright/test";
import { open } from "./every-page";

/**
 * D-643: one choice per person on every bid's list. Checked, Add approves the sent words as sent under the person's
 * name; unchecked, Add puts them in unreviewed and the toast says so. The choice is kept across visits
 * (seed-trust-at-add.ts makes the bid). `SHOTS_DIR` set keeps a picture of each step for review.
 */
const BID = "Harbor County Courts Fines Collection";

async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true });
}

async function openBid(page: Page) {
  await open(page, "/content/inbox");
  await page.getByRole("navigation", { name: "Bids" }).getByRole("link", { name: new RegExp(BID) }).click();
  await expect(page.getByRole("heading", { name: BID })).toBeVisible();
}

const toast = (page: Page) => page.locator("[data-sonner-toast][data-front=true]");
const card = (page: Page, question: string) => page.locator("[data-candidate]").filter({ hasText: question });

test("checked, Add approves as sent; unchecked, Add is unreviewed and the choice is kept", async ({ page }) => {
  await openBid(page);
  const box = page.getByRole("checkbox", { name: /^Approve as sent to Harbor County Courts, [A-Z][a-z]{2} \d{1,2}, \d{4}$/ });
  await expect(box).toBeChecked();
  await shot(page, "1-checked");

  await card(page, "confirm a debtor's identity").getByRole("button", { name: "Add to library" }).click();
  await expect(toast(page)).toContainText(/Added to the library, approved as sent to Harbor County Courts, /);
  await shot(page, "2-approved-toast");

  await box.click();
  await expect(box).not.toBeChecked();
  await card(page, "list of payments").getByRole("button", { name: "Add to library" }).click();
  await expect(toast(page)).toContainText("Added to the library as unreviewed. Approve it on To review.");
  await shot(page, "3-unreviewed-toast");

  // One key per person: Undo brings the answer back, and the box is still unchecked after a reload.
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /^Approve as sent to Harbor County Courts/ })).not.toBeChecked();
  await shot(page, "4-unchecked-kept");
});
