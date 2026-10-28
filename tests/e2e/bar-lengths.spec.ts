import { expect, test } from "@playwright/test";

/**
 * DESIGN principle 1, truth first: in an Insights bar list every row's bar track is the same width, so a bar's
 * length is its number. A row that sized its own track gave a longer value a shorter track, and 22 drew longer
 * than 35. Checked on every Insights view at a laptop's width and a phone's.
 */
const VIEWS = ["/insights", "/insights?view=library", "/insights?view=team"];

for (const width of [1280, 400]) {
  test(`Insights bar tracks share one width per column at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let lists = 0;
    for (const url of VIEWS) {
      await page.goto(url);
      await expect(page.locator("main")).toBeVisible();
      // Each bar list: the tracks of its rows, grouped by the column they start in (a two-up list has two).
      const found = await page.locator("ul[aria-label]").evaluateAll((uls) =>
        uls
          .map((ul) => {
            const tracks = [...ul.querySelectorAll(":scope > li > * > span[aria-hidden].relative")].map((t) => t.getBoundingClientRect());
            const byColumn = new Map<number, number[]>();
            for (const r of tracks) byColumn.set(Math.round(r.left), [...(byColumn.get(Math.round(r.left)) ?? []), r.width]);
            return { list: ul.getAttribute("aria-label"), rows: tracks.length, columns: [...byColumn.values()] };
          })
          .filter((l) => l.rows > 1),
      );
      for (const l of found) {
        lists++;
        for (const widths of l.columns) expect(Math.max(...widths) - Math.min(...widths), `${url} › ${l.list}: track widths ${widths.map(Math.round).join(", ")}`).toBeLessThanOrEqual(1);
      }
    }
    expect(lists, "bar lists found").toBeGreaterThan(0);
  });
}
