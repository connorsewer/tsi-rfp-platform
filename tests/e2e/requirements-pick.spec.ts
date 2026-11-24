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

/**
 * After an act the server sends the whole list again, every row a new object. A row whose content did not change keeps
 * its object (`useSteadyRows`), so a join changes the rows it joined and the row above them, nothing else: a redraw of every row cost about
 * 1.5 s at PECO's size.
 */
test("Join rows changes the rows it joins and the row above, no other", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rfps");
  // The RFP and rows the join test in requirements-pages.spec.ts joins: two rows with no gate, next to each other.
  const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.nth(3)).toBeVisible();
  const count = await rows.count();
  const at = 1;
  await rows.nth(at).getByRole("checkbox").click();
  await rows.nth(at + 1).getByRole("checkbox").click();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await expect(bar).toContainText("2 selected");
  const [above, kept, gone] = await Promise.all([at - 1, at, at + 1].map(async (i) => (await rows.nth(i).getAttribute("data-row"))!));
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
  await bar.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Join rows" }).click();
  await expect(page.getByText(/^2 rows joined into /)).toBeVisible();
  await expect(rows).toHaveCount(count - 1);
  const touched = await page.evaluate(() => [...(window as unknown as { e2eTouched: Set<string> }).e2eTouched]);
  // The picked rows lose their ticks, the kept row takes the joined words, and the row above it offers to join a
  // different next row now. No other row changes.
  expect(touched.sort()).toEqual([above, kept, gone].sort());
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(count);
});

/**
 * After a press the root layout draws the side menu from the Today acts held from before it, and works them out
 * again after the response (railActs with defer: about 0.75 s on live, 11-20). The shell then reads its state once
 * more, with no move, so the Today count catches up with the press.
 */
test("After a press the side menu reads its state once more, so its Today count is current", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.nth(3)).toBeVisible();
  const count = await rows.count();
  await rows.nth(1).getByRole("checkbox").click();
  await rows.nth(2).getByRole("checkbox").click();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  const shellRead = page.waitForResponse((r) => r.url().includes("/api/shell?") && r.request().method() === "GET");
  await bar.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Join rows" }).click();
  await expect(page.getByText(/^2 rows joined into /)).toBeVisible();
  const read = (await (await shellRead).json()) as { counts: { today: number }; railHeld: boolean };
  expect(read.railHeld).toBe(false);
  const today = page.getByRole("navigation").getByRole("link", { name: /^Today/ });
  if (read.counts.today > 0) await expect(today).toContainText(String(read.counts.today));
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(count);
});

/**
 * D-532: Goes in for the rows picked sets every picked heading's and question's place in one press, and the toast's
 * Undo takes the whole press back (Nikki, NJNG: one row's Goes in changed only that row).
 */
test("Goes in for the picked rows places each of them, and Undo puts them all back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "Saskatchewan" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements?kind=question`);
  const rows = page.locator("tbody tr[data-row]");
  await expect(rows.nth(2)).toBeVisible();
  for (const i of [0, 1, 2]) await rows.nth(i).getByRole("checkbox").click();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await expect(bar).toContainText("3 selected");
  await bar.getByRole("button", { name: "Goes in for 3" }).click();
  await page.getByRole("menuitem", { name: "Word, then buyer's spreadsheet" }).click();
  await expect(page.getByText("3 rows go in Word, then the buyer's spreadsheet.")).toBeVisible();
  for (const i of [0, 1, 2]) await expect(rows.nth(i)).toContainText("Word, then buyer's spreadsheet");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Back to where they were.")).toBeVisible();
  for (const i of [0, 1, 2]) await expect(rows.nth(i)).not.toContainText("Word, then buyer's spreadsheet");
});
