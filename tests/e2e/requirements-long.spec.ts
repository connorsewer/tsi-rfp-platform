import { expect, test } from "@playwright/test";

/**
 * A Requirements list of thousands of rows opens and stays usable: the table draws only the rows near the screen, the
 * last row is there when the list is scrolled to it, and J walks past the rows the first draw holds. A browser that
 * draws every row of a list this long stops answering.
 */
test("a 3,000-row Requirements list draws only the rows near the screen, and every row can be reached", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Harbor Point Bridge Authority" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.first()).toContainText("toll account item 1.");
  expect(await rows.count()).toBeLessThan(200);
  // The browser's own Find reaches only drawn rows, so the page says where to search every row.
  await expect(page.getByText("Use Find here (/) to search every row.")).toBeVisible();

  // J walks down from the first row past the first draw's rows; the row it lands on is drawn, on screen and selected.
  await expect(async () => {
    await rows.first().focus();
    await expect(rows.first()).toHaveAttribute("data-selected", "true", { timeout: 1000 });
  }).toPass();
  for (let i = 0; i < 80; i++) await page.keyboard.press("j");
  const walked = page.locator("tbody tr[data-row]", { hasText: "toll account item 81." });
  await expect(walked).toBeInViewport();
  await expect(walked).toHaveAttribute("data-selected", "true");

  // The last row is at the end of the scroll, drawn once the list is scrolled there.
  await page.locator('[data-slot="table-container"]').filter({ has: page.locator("tbody tr[data-row]") }).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  const last = page.locator("tbody tr[data-row]", { hasText: "toll account item 3000." });
  await expect(last).toBeInViewport();
  expect(await rows.count()).toBeLessThan(200);
  // A screen reader hears the whole list's size and each drawn row's place in it: the last row is the last line.
  const total = await page.getByRole("table", { name: "Requirements" }).getAttribute("aria-rowcount");
  expect(Number(total)).toBeGreaterThan(3000);
  await expect(last).toHaveAttribute("aria-rowindex", total!);
});

// On a phone the table only scrolls sideways and the pane around it scrolls the rows; that pane bounds the drawn rows.
test("on a phone a 3,000-row Requirements list draws only the rows near the screen, and a fast scroll leaves no gap", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Harbor Point Bridge Authority" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.first()).toContainText("toll account item 1.");
  await page.locator("main").locator("div").filter({ has: rows }).last().evaluate((table) => {
    let box = table.parentElement;
    while (box && !(["auto", "scroll"].includes(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
    box!.scrollTo({ top: box!.scrollHeight / 2 });
  });
  await expect(async () => {
    const onScreen = await rows.evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).length);
    expect(onScreen).toBeGreaterThan(2);
  }).toPass();
  expect(await rows.count()).toBeLessThan(200);
});
