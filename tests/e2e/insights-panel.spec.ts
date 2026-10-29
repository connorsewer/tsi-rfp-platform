import { expect, test } from "@playwright/test";

/**
 * D-327 part c: a bar row with something in it opens a panel of what it counts. The URL holds it, so Back closes it;
 * Escape closes it too and the row takes focus again. A key the page does not know opens nothing; a stale one says so.
 */
test("a stage row opens its RFPs; Escape and Back close the panel", async ({ page }) => {
  await page.goto("/insights?view=leadership");
  await expect(page.getByText("Press a row to list its RFPs.")).toBeVisible();
  const row = page.getByRole("list", { name: "Open RFPs by stage" }).locator("a[aria-haspopup=dialog]").first();
  const key = await row.getAttribute("data-open-key");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`open=${encodeURIComponent(key!).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const panel = page.getByRole("dialog");
  await expect(panel.getByText("Where the open RFPs are")).toBeVisible();
  await expect(panel.getByText("As of today.")).toBeVisible();
  await expect(panel.getByRole("list").getByRole("link").first()).toBeVisible();
  // The pressed row shows it is the open one.
  await expect(page.locator(`[data-open-key="${key}"]`)).toHaveAttribute("aria-current", "true");

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/open=/);
  await expect(page.locator(`[data-open-key="${key}"]`)).toBeFocused();

  await page.locator(`[data-open-key="${key}"]`).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a key the page does not know opens nothing; a stale one says nothing matches", async ({ page }) => {
  await page.goto("/insights?view=leadership&open=nothing:here");
  await expect(page.getByRole("heading", { name: "Leadership" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/insights?view=team&open=work:Nobody%20here");
  await expect(page.getByRole("dialog").getByText("Nothing is listed for this row.")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 400, height: 860 } });
  test("Open work lists its items in a bottom sheet with a 44 px Close", async ({ page }) => {
    await page.goto("/insights?view=team");
    const row = page.getByRole("list", { name: "Open work by function" }).locator("a[aria-haspopup=dialog]").first();
    await row.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("Open work by function")).toBeVisible();
    await expect(sheet.getByText(/Waiting \d+ days?/).first()).toBeVisible();
    const close = sheet.getByRole("button", { name: "Close" });
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(sheet).toHaveCount(0);
  });
});
