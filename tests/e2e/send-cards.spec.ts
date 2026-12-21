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
  // Any bid's Send page has both cards; the first row's bid is enough. evaluateAll does not wait, so the list must be there first.
  await expect(page.locator("#main a[href^='/rfps/']").first()).toBeAttached();
  const hrefs = await page.locator("#main a[href^='/rfps/']").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const id = hrefs.map((h) => /^\/rfps\/([0-9a-f-]{36})/.exec(h)?.[1]).find(Boolean);
  expect(id, "a bid on /rfps").toBeTruthy();
  await page.goto(`/rfps/${id}/export`);

  const buyer = page.locator("#s-docx");
  const team = page.locator("#s-word");
  await expect(team.getByRole("link", { name: "Download the review copy" })).toBeVisible();
  await expect(team.getByRole("link", { name: "Download the working copy" })).toBeVisible();
  await expect(buyer.getByText(/review copy/i)).toHaveCount(0);

  await page.locator("[data-export]").click();
  await expect(page.getByRole("menuitem", { name: "Review copy (Word)", exact: true })).toBeVisible();
});
