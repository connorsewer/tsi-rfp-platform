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
 *
 * Signed-out pages (P-14). Every shot is taken in a fresh context with no session, so /sign-in shows only
 * when the server has sign-in on; with it off the page redirects to Today and used to be saved as if it
 * were the sign-in screen. A signed-out page that lands elsewhere is now skipped with the reason. To shoot it:
 *
 *   SIGN_IN=on SITE_PASSWORD=<any> scripts/fixture-server.sh 3300 /tmp/fixture.sqlite
 *   DESIGN_SHOTS_SITE_PASSWORD=<the same> npx tsx scripts/design-shots.ts --out <dir> --pages /sign-in
 *
 * A fresh workspace shows "Set up sign-in" first; with DESIGN_SHOTS_SITE_PASSWORD set, a throwaway
 * context claims it as a first super admin, so the shots are of the "Sign in" form people see.
 * `--packet /r/<token>` adds the expert packet (the whole page, reply form included) as `expert-packet`.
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

const packet = arg("packet");
const pages = [...(arg("pages")?.split(",") ?? pagesFromCoverage()), ...(packet ? [packet] : [])];
// Pages a signed-in person is redirected away from: a shot of where they land is not a shot of the page.
const SIGNED_OUT = /^\/(sign-in|welcome|r)(\/|$|\?)/;
const name = (url: string) => (packet && url === packet ? "expert-packet" : url).replace(/^\//, "").replace(`rfps/${SGI}/`, "rfp-").replace(/[/?=&]+/g, "_") || "root";

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const sitePassword = process.env.DESIGN_SHOTS_SITE_PASSWORD;
  if (sitePassword && pages.some((u) => u.startsWith("/sign-in"))) {
    const claim = await browser.newContext();
    const form = await claim.newPage();
    await form.goto(base + "/sign-in", { waitUntil: "load" });
    if (await form.getByLabel("Site password").count()) {
      await form.getByLabel("Your name").fill("Avery Shots");
      await form.getByLabel("Work email").fill("avery.shots@example.com");
      await form.getByLabel("Your new password").fill("design-shots-only-0001");
      await form.getByLabel("Site password").fill(sitePassword);
      await form.getByRole("button", { name: "Set up and sign in" }).click();
      await form.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
    }
    await claim.close();
  }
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
        // A redirect from a streamed page lands client-side, so the address is read after the wait.
        const landed = new URL(page.url()).pathname;
        if (landed !== url.split("?")[0]) {
          if (SIGNED_OUT.test(url)) {
            console.log(`skipped ${url} (redirected to ${landed}: is the server running with SIGN_IN=on?)`);
            continue;
          }
          console.log(`note: ${url} landed on ${landed}`);
        }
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
        // fullPage: a page that scrolls the window (the expert packet, sign-in) is shot whole, not cut at the viewport (P-14).
        await page.screenshot({ path: path.join(out, `${name(url)}-${width}-${theme}.png`), fullPage: true });
        await page.setViewportSize({ width, height: 900 });
      }
      await context.close();
    }
  }
  await browser.close();
  console.log(`${pages.length} pages, 4 shots each, in ${out}`);
})();
