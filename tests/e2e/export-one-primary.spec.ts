import { expect, test } from "@playwright/test";

const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** D-636 (E-48): Export has one ink button, the next step: the download until a file is exported, then Authorize the submission. */
test("Export's one primary is the next step", async ({ page }) => {
  await page.goto(`/rfps/${RFP}/export`);
  const ink = page.locator("#main :is(a, button).bg-primary:visible");
  await expect(ink).toHaveCount(1);
  await expect(ink).toHaveText(/Download branded \.docx|Authorize the submission/);
  // D-545: open work describes Authorize, never disables it.
  await expect(page.getByRole("link", { name: "Authorize the submission" })).toBeEnabled();
});
