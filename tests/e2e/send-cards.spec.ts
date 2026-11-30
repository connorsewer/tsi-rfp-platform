import { expect, test } from "@playwright/test";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * D-581. Submit › Export's "For the buyer" card holds only what the buyer gets; the review copy, which holds
 * unapproved answers with sources and checks, sits under "For the team" beside the working copy, and the header's
 * Export menu calls it by the same name. The Word routes serve a super admin, so this runs as the second one.
 */
test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ storageState: JOANNA });

test("the review copy is the team's, under one name, never in the buyer's card", async ({ page }) => {
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/export`);

  const buyer = page.locator("#s-docx-h");
  const team = page.locator("#s-word-h");
  await expect(team.getByRole("link", { name: "Download the review copy" })).toBeVisible();
  await expect(team.getByRole("link", { name: "Download the working copy" })).toBeVisible();
  await expect(buyer.getByText(/review copy/i)).toHaveCount(0);

  await page.locator("[data-export]").click();
  await expect(page.getByRole("menuitem", { name: "Review copy (Word)", exact: true })).toBeVisible();
});
