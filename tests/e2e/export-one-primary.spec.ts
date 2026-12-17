import { expect, test } from "@playwright/test";
import { SGI } from "./every-page";

/** D-636 (E-48): Export has one ink button, the always-human act that ends the bid; every download is the outline one. */
test("Export's one primary is Authorize the submission", async ({ page }) => {
  await page.goto(`/rfps/${SGI}/export`);
  const ink = page.locator("#main :is(a, button).bg-primary:visible");
  await expect(ink).toHaveCount(1);
  await expect(ink).toHaveText("Authorize the submission");
});
