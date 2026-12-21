import { expect, test, type Page, type Request } from "@playwright/test";
import { SGI } from "./every-page";

/**
 * D-556. The live site runs every request on one Node event loop, so each request a page sends makes every
 * other person wait. A page load sends the page itself and the shell's one read, and nothing for the links
 * it shows: a link fetches its page when a person points at it or moves focus to it, not when it appears
 * on screen. Before this rule, opening Today sent 35 prefetches and each one rebuilt the rail on the server.
 */

/** Requests to the app's own pages and routes: not scripts, styles, fonts or pictures. */
function appRequests(page: Page): Request[] {
  const seen: Request[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith("/_next/") || /\.(js|css|woff2?|png|svg|ico|jpg)$/.test(url.pathname)) return;
    seen.push(r);
  });
  return seen;
}

/** Every request the page sent has ended, and none started for 500 ms: networkidle, measured from now. */
function quietWatch(page: Page) {
  let open = 0;
  let last = Date.now();
  page.on("request", () => ((open += 1), (last = Date.now())));
  const ended = () => ((open -= 1), (last = Date.now()));
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return () => expect.poll(() => open === 0 && Date.now() - last >= 500, { intervals: [100] }).toBe(true);
}

const describe = (rs: Request[]) => rs.map((r) => `${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`);

/**
 * The page is drawn and the shell has answered: everything a load sends has gone out. Next starts the prefetches
 * for links in view right after hydration, well inside networkidle's 500 ms quiet window, so a page that still
 * sent them would fail here.
 */
async function settled(page: Page) {
  await page.waitForLoadState("networkidle");
}

for (const path of ["/today", `/rfps/${SGI}/requirements`, "/rfps"]) {
  test(`opening ${path} sends no prefetch for the links it shows`, async ({ page }) => {
    const seen = appRequests(page);
    await page.goto(path);
    await settled(page);
    const prefetches = seen.filter((r) => r.headers()["next-router-prefetch"] !== undefined);
    expect(describe(prefetches)).toEqual([]);
    // The document, the shell's one read and the update check: 3 is the budget.
    expect(describe(seen).length, describe(seen).join("\n")).toBeLessThanOrEqual(3);
  });
}

test("pointing at a link fetches its page ahead, once", async ({ page }) => {
  const seen = appRequests(page);
  const quiet = quietWatch(page);
  await page.goto("/today");
  await settled(page);
  const before = seen.length;
  const toRfps = () => seen.slice(before).filter((r) => r.headers()["next-router-prefetch"] !== undefined && new URL(r.url()).pathname === "/rfps");
  const rfps = page.getByRole("link", { name: /^RFPs\b/ }).first();
  await rfps.hover();
  await expect.poll(() => toRfps().length).toBeGreaterThanOrEqual(1);
  // One fetch ahead is the page's tree and then its parts, sent one after the other. waitForLoadState returns at
  // once on a page that was idle before, so it could count the tree alone (CI, 22 Nov): wait for real quiet.
  await quiet();
  const once = toRfps().length;
  await page.mouse.move(0, 0);
  await rfps.hover();
  await quiet();
  expect(describe(toRfps())).toHaveLength(once);
  await rfps.click();
  await expect(page).toHaveURL(/\/rfps$/);
});
