/**
 * Screenshots for a design review: each page in light and dark, at 1280 and 400 px wide, the whole page.
 * UI work tool, not part of the app. Run it against the built app on the UI fixture:
 *
 *   npm run build && scripts/fixture-server.sh 3300 /tmp/fixture.sqlite      # in another shell
 *   npx tsx scripts/design-shots.ts --out <dir> [--wave 1 | --pages /today,/rfps] [--base http://127.0.0.1:3300]
 *
 * `--wave` shoots the pages src/lib/design/v2-coverage.ts gives that wave (`--wave v2` the ones done);
 * with neither flag it shoots every page. A page with an id in its path other than the fixture's RFP
 * is skipped unless named in `--pages`. Files are named <page>-<width>-<theme>.png.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { PAGE_COVERAGE } from "@/lib/design/v2-coverage";

// The fixture's Saskatchewan RFP (seed-ui-fixture.ts), the same one tests/e2e opens.
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const out = arg("out");
if (!out) {
  console.error("Name a folder: --out <dir>");
  process.exit(1);
}
const base = arg("base") ?? "http://127.0.0.1:3300";
const wave = arg("wave");

function pagesFromCoverage(): string[] {
  return Object.entries(PAGE_COVERAGE)
    .filter(([, c]) => c !== "redirect" && (wave === undefined || String(c) === wave))
    .map(([route]) => `/${route.replace("[rfp_id]", SGI)}`)
    .filter((url) => !/\[/.test(url));
}

const pages = arg("pages")?.split(",") ?? pagesFromCoverage();
const name = (url: string) => url.replace(/^\//, "").replace(`rfps/${SGI}/`, "rfp-").replace(/[/?=&]+/g, "_") || "root";

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  for (const theme of ["light", "dark"] as const) {
    for (const width of [1280, 400]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 2 });
      await context.addCookies([{ name: "tsi_rail", value: "expanded", url: base }]);
      const page = await context.newPage();
      for (const url of pages) {
        const response = await page.goto(base + url, { waitUntil: "load" }).catch(() => null);
        if (!response || response.status() >= 400) {
          console.log(`skipped ${url} (${response?.status() ?? "no answer"})`);
          continue;
        }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(800);
        // The page scrolls inside the work panel (or a pane in it), not the window, so the window grows by
        // what the longest scroller holds beyond its height.
        const extra = await page.evaluate(() => {
          let most = 0;
          for (const el of Array.from(document.querySelectorAll("*"))) {
            const overflow = getComputedStyle(el).overflowY;
            if ((overflow === "auto" || overflow === "scroll") && el.clientHeight > 300) most = Math.max(most, el.scrollHeight - el.clientHeight);
          }
          return most;
        });
        if (extra > 0) await page.setViewportSize({ width, height: Math.min(900 + extra, 8000) });
        await page.screenshot({ path: path.join(out, `${name(url)}-${width}-${theme}.png`) });
        await page.setViewportSize({ width, height: 900 });
      }
      await context.close();
    }
  }
  await browser.close();
  console.log(`${pages.length} pages, 4 shots each, in ${out}`);
})();
