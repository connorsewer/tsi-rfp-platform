import { expect, test } from "@playwright/test";

const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** D-636 (E-48), D-650 (X-59): Export has one ink button, the next step. The fixture's bid is past its due day, so it is It went out. */
test("Export's one primary is the next step", async ({ page }) => {
  await page.goto(`/rfps/${RFP}/export`);
  const ink = page.locator("#main :is(a, button).bg-primary:visible");
  await expect(ink).toHaveCount(1);
  await expect(ink).toHaveText("It went out");
  // D-545: open work describes Authorize, never disables it.
  await expect(page.getByRole("link", { name: "Authorize the submission" })).toBeEnabled();
});
