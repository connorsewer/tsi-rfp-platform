import { expect, test } from "@playwright/test";

/**
 * A long Requirements list (PECO: about 750 rows) stays quick to pick from: a press on one row's box changes that row,
 * the row the cursor leaves and the selection bar, and nothing in any other row. A redraw of every row costs about a
 * second a press at that size.
 */
test("a press on a row's box changes that row and the one the cursor leaves, no other", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Saskatchewan" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.nth(5)).toBeVisible();

  // The first pick opens the selection bar; the second is the press a person repeats down the list.
  await rows.nth(2).getByRole("checkbox").click();
  await expect(page.getByRole("toolbar", { name: "Change the selected requirements" })).toContainText("1 selected");
  const before = (await rows.nth(2).getAttribute("data-row"))!;
  const pressed = (await rows.nth(4).getAttribute("data-row"))!;
  await page.evaluate(() => {
    const w = window as unknown as { e2eTouched: Set<string> };
    w.e2eTouched = new Set();
    new MutationObserver((list) => {
      for (const m of list) {
        const row = (m.target instanceof Element ? m.target : m.target.parentElement)?.closest("tbody tr[data-row]");
        if (row) w.e2eTouched.add((row as HTMLElement).dataset.row!);
      }
    }).observe(document.querySelector("tbody")!, { subtree: true, attributes: true, childList: true, characterData: true });
  });
  await rows.nth(4).getByRole("checkbox").click();
  await expect(page.getByRole("toolbar", { name: "Change the selected requirements" })).toContainText("2 selected");
  await expect(rows.nth(4).getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
  const touched = await page.evaluate(() => [...(window as unknown as { e2eTouched: Set<string> }).e2eTouched]);
  // The row pressed before loses the cursor, which follows the press (J and K walk from it).
  expect(touched.sort()).toEqual([before, pressed].sort());
});
