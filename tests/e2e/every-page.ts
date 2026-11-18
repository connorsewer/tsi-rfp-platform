import { expect, type Page } from "@playwright/test";

/** Every page a person reaches, and how to open one and wait for it to settle (narrow.spec.ts, press-areas.spec.ts). */
export const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
// Not the RFP's own address: it sends the person on to the stage that needs them, which is on this list.
export const STAGES = ["overview", "decision", "decision/summary", "requirements", "extraction", "plan", "drafting", "drafting/document", "drafting/library", "drafting/registry", "drafting/proposal", "drafting/changes", "review", "review/approve", "review/final-qa", "qa", "package", "export", "submission", "submission/debrief", "timeline"];
export const PAGES = [
  "/today",
  "/rfps",
  "/intake",
  "/insights",
  "/insights?view=library",
  "/insights?view=team",
  "/insights?view=fix",
  "/insights?view=mine",
  "/content",
  "/content/search?q=security",
  "/content/facts",
  "/content/review",
  "/content/owners",
  "/content/inbox",
  "/people",
  "/feedback",
  "/policy",
  "/settings",
  "/settings/people",
  "/settings/crm",
  "/settings/agents",
  "/settings/system",
  "/settings/system/activity",
  "/settings/system/ask-flags",
  "/settings/system/labels",
  ...STAGES.map((s) => `/rfps/${SGI}/${s}`),
];

/** Opens a page and waits for it to settle: a page can replace its own URL once (a default tab, Ask's keys put back). */
export async function open(page: Page, url: string) {
  for (let tries = 0; ; tries++) {
    try {
      const response = await page.goto(url, { waitUntil: "load" });
      expect(response?.status(), `${url} answered`).toBeLessThan(400);
      break;
    } catch (e) {
      if (tries === 2 || !/interrupted by another navigation|ERR_ABORTED/.test(String(e))) throw e;
    }
  }
  await expect(page.locator("#main")).toBeVisible();
  // Widths are read once the faces have loaded and the tables have measured which columns show.
  await settle(page);
}

/**
 * Every face the page declares loaded (a weight first used late would swap in after the read), and
 * every table measured: until it has, a full-width row counts a dropped column (table.tsx). A track
 * or chip row likewise measures whether it fits before it is read (sub-nav.tsx, facet-chips.tsx).
 */
export async function settle(page: Page) {
  for (let tries = 0; ; tries++) {
    try {
      // Hydrated first: the server draws the wide layout (usePhone reads false there), and a phone read before React takes
      // the page over sees the wide controls, so a check of sizes passes or fails with the runner's speed.
      await page.waitForFunction(() => {
        const main = document.querySelector("#main");
        return !!main && Object.keys(main).some((k) => k.startsWith("__reactFiber$"));
      });
      // Every streamed part swapped in: until then it waits hidden in a div[id^="S:"], with its skeleton in place of a template[id^="B:"].
      await page.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"], template[id^="B:"]'));
      await page.waitForFunction(() => !document.querySelector('[data-slot="table-container"]:not([data-measured]), [data-slot="fit"]:not([data-measured])'));
      await page.evaluate(async () => {
        await Promise.all(Array.from(document.fonts).map((face) => face.load().catch(() => null)));
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        // Hydrated is not drawn for a phone yet: a control that reads usePhone draws the wide one first and swaps
        // after hydration, later on a busy runner. So the read waits until the page has stopped changing for a
        // moment, or 5 seconds have passed (a clock or a spinner never stops).
        await new Promise<void>((done) => {
          let quiet = window.setTimeout(finish, 300);
          const cap = window.setTimeout(finish, 5_000);
          const watch = new MutationObserver(() => {
            window.clearTimeout(quiet);
            quiet = window.setTimeout(finish, 300);
          });
          function finish() {
            watch.disconnect();
            window.clearTimeout(quiet);
            window.clearTimeout(cap);
            done();
          }
          watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        });
      });
      return;
    } catch (e) {
      // A page that sends the person on (an RFP to its current stage, a deep link put in the URL) moves after it loads: settle where it lands.
      if (tries === 2 || !/Execution context was destroyed/.test(String(e))) throw e;
      await page.waitForLoadState("load");
      await expect(page.locator("#main")).toBeVisible();
    }
  }
}

