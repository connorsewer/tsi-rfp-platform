import { expect, test, type Page } from "@playwright/test";

/**
 * D-556. Ask draws once the page knows its width, so a phone mounts it once (in the sheet) instead of in the
 * desktop dock first. It must still open whole: no empty panel, no layout shift, and ⌘J/Ctrl+J right after
 * load puts the composer in place.
 */

/** Adds up the page's layout shifts from the first paint on, as the browser reports them. */
async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { shifted: number }).shifted = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!e.hadRecentInput) (window as unknown as { shifted: number }).shifted += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}
const shifted = (page: Page) => page.evaluate(() => (window as unknown as { shifted: number }).shifted);

const ask = (page: Page) => page.getByRole("complementary", { name: "Ask" });

for (const [label, width, height] of [["desktop", 1280, 800], ["phone", 400, 800]] as const) {
  test.describe(label, () => {
    test.use({ viewport: { width, height } });

    test("a page opened with Ask open draws it whole, once, without a shift", async ({ page }) => {
      // The second visit on this screen: the first one told the server how wide it is.
      // RFPs, not Today: Today folds its own Ask field away once Ask is open, a shift of its own (on main too).
      await page.goto("/rfps");
      await page.waitForLoadState("networkidle");
      await watchShifts(page);
      const reads: string[] = [];
      page.on("request", (r) => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith("/api/ask/")) reads.push(path);
      });
      await page.goto("/rfps?ask=new");
      await expect(ask(page).getByRole("textbox")).toBeVisible();
      await page.waitForLoadState("networkidle");
      // Each of Ask's reads goes out once: it mounted once.
      expect(reads.length, reads.join("\n")).toBe(new Set(reads).size);
      expect(await shifted(page)).toBeLessThan(0.02);
    });

    test("Ctrl+J right after load opens Ask with its composer in place", async ({ page }) => {
      await watchShifts(page);
      await page.goto("/today");
      await page.waitForFunction(() => {
        const main = document.querySelector("#main");
        return !!main && Object.keys(main).some((k) => k.startsWith("__reactFiber$"));
      });
      await page.keyboard.press("Control+j");
      await expect(ask(page).getByRole("textbox")).toBeVisible({ timeout: 2_000 });
      expect(await shifted(page)).toBeLessThan(0.02);
    });
  });
}
