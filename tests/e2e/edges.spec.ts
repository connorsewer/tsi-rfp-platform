import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * D-307, one page edge. On every page the title and the first thing on each line of the page (a list's rows,
 * a toolbar, a card, a table's first column, an empty state's icon) start on the page's gutter: 28 px from the
 * work panel's edge, 16 on a phone or in a pane under 36rem beside Ask. Checked at a laptop's width and at a wide monitor's, where the RFP frame
 * once moved inward while edge-to-edge pages stayed put, on a phone, and with Ask docked beside an RFP.
 *
 * A page that fails names its title edge and its content edge. The fix is `px-(--gutter)` on the part that
 * drifted (globals.css), never a number of its own.
 */
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const STAGES = ["overview", "decision", "decision/summary", "requirements", "extraction", "plan", "drafting", "drafting/document", "drafting/library", "drafting/registry", "drafting/proposal", "drafting/changes", "review", "review/approve", "review/final-qa", "qa", "package", "export", "submission", "submission/debrief", "timeline"];
const PAGES = [
  "/today",
  "/rfps",
  "/intake",
  "/insights",
  "/content",
  "/content/facts",
  "/content/review",
  "/content/owners",
  "/content/inbox",
  "/people",
  "/feedback",
  "/policy",
  "/settings",
  "/settings/people",
  "/settings/system",
  ...STAGES.map((s) => `/rfps/${SGI}/${s}`),
];

// Each page loads once and is read at every width in turn: the layout is CSS (media and container queries), so a
// resize redraws it as a fresh load would, at a third of the time (#800 added two minutes to CI's e2e step).
const SIZES = [
  { name: "laptop", viewport: { width: 1280, height: 900 }, gutter: 28 },
  { name: "wide monitor", viewport: { width: 1920, height: 1000 }, gutter: 28 },
  { name: "phone", viewport: { width: 390, height: 844 }, gutter: 16 },
] as const;

// Ask docked at its widest beside an RFP, on a page of each kind: a card page, a split list, the document, an
// edge-to-edge table, a list beside its detail and a reading page. Below about 1,190 px Ask opens over the page instead.
const DOCKED = ["overview", "drafting", "drafting/document", "requirements", "review", "submission"].map((s) => `/rfps/${SGI}/${s}`);

/** Where the page's title and its content start, in px from the work panel's left edge. */
async function edges(page: Page) {
  return page.evaluate(() => {
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && Number(s.opacity) > 0 && !el.closest('.sr-only, [data-slot="tooltip-content"]');
    };
    const main = document.querySelector("#main")!;
    const panel = main.getBoundingClientRect();
    const root = document.querySelector("#work") ?? main;
    const top = root.getBoundingClientRect().top;
    const rects = (el: Node) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.left < panel.right);
    };
    // The content's first 600 px under the frame's own head (the RFP header and stage bar, or the top bar).
    const textLeft = (el: Node) => rects(el).filter((r) => r.top >= top - 1 && r.top < top + 600);
    const h1 = Array.from(main.querySelectorAll("h1")).find(shown);
    const title = h1 ? Math.min(...rects(h1).map((r) => r.left), Infinity) : Infinity;
    // The first thing on each line: any text, any icon, and any box drawn with an edge or a fill (a card, a field, a tile),
    // except boxes that run from the panel's own edge (a list column, a selected row's fill).
    const starts: number[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim() || !shown(n.parentElement!) || n.parentElement!.closest('[aria-hidden="true"]')) continue;
      starts.push(...textLeft(n).map((r) => r.left));
    }
    for (const el of Array.from(root.querySelectorAll("*"))) {
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12 || r.left <= panel.left + 1 || r.top < top - 1 || r.top > top + 600 || !shown(el)) continue;
      const s = getComputedStyle(el);
      const drawn = el.tagName === "svg" || parseFloat(s.borderLeftWidth) > 0 || (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent");
      if (drawn) starts.push(r.left);
    }
    const round = (v: number) => Math.round(v - panel.left);
    return { title: round(title), content: round(Math.min(...starts)) };
  });
}

/** Opens a page in a context with the rail open and Ask's dock at its widest. */
async function open(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport, reducedMotion: "reduce" });
  await context.addCookies([
    { name: "tsi_rail", value: "expanded", url: E2E.baseURL },
    { name: "tsi_ev_width", value: "560", url: E2E.baseURL },
  ]);
  return { context, page: await context.newPage() };
}

async function go(page: Page, path: string) {
  const response = await page.goto(path, { waitUntil: "load" });
  expect(response?.status(), `${path} answered`).toBeLessThan(400);
  // A redirect() under loading.tsx arrives after the shell as a refresh tag (/content/inbox to its first bid): wait for it to land.
  const target = await page
    .evaluate(() => {
      const to = document.querySelector("meta#__next-page-redirect")?.getAttribute("content")?.split("url=")[1];
      return to ? new URL(to, location.href).href : null;
    })
    .catch(() => null);
  if (target) await page.waitForURL(target);
  await page.waitForLoadState("load");
  await expect(page.locator("#main")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** Reads the page's edges until its title and content are both on the gutter, or for 5 s, then notes any that is
 * off it (2 px allowed for a glyph's side bearing). A streamed page fills in after load and the rail folds beside Ask
 * after it opens, so the first read can be early. `gutter` reads the pane it is checked against. */
async function check(page: Page, where: string, gutter: (pane: number) => number, off: string[]) {
  let miss: string[] = [];
  const read = async () => {
    const [e, pane] = await Promise.all([edges(page), page.locator("#main").evaluate((m) => m.getBoundingClientRect().width)]);
    const g = gutter(pane);
    miss = [];
    if (!Number.isFinite(e.title) || Math.abs(e.title - g) > 2) miss.push(`${where}: title at ${e.title}px (pane ${Math.round(pane)}px, gutter ${g})`);
    if (!Number.isFinite(e.content) || Math.abs(e.content - g) > 2) miss.push(`${where}: content starts at ${e.content}px (pane ${Math.round(pane)}px, gutter ${g})`);
    return miss.length;
  };
  await expect.poll(read, { timeout: 5_000 }).toBe(0).catch(() => off.push(...miss));
}

test("every page starts on one edge, on a laptop, a wide monitor and a phone", async ({ browser }) => {
  test.setTimeout(PAGES.length * 8_000);
  const { context, page } = await open(browser, SIZES[0].viewport);
  const off: string[] = [];
  for (const path of PAGES) {
    await test.step(path, async () => {
      await page.setViewportSize(SIZES[0].viewport);
      await go(page, path);
      for (const size of SIZES) {
        await page.setViewportSize(size.viewport);
        // Two frames: the resize lays out, then any part that measures itself settles.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await check(page, `${path} (${size.name})`, () => size.gutter, off);
      }
    });
  }
  await context.close();
  expect(off, "pages off the edge").toEqual([]);
});

test("with Ask docked, a page of each kind keeps one edge", async ({ browser }) => {
  test.setTimeout(DOCKED.length * 15_000);
  const { context, page } = await open(browser, { width: 1280, height: 900 });
  const off: string[] = [];
  for (const path of DOCKED) {
    await test.step(path, async () => {
      await go(page, path);
      // ⌘J, pressed again until the page has hydrated and takes it (narrow.spec.ts).
      await expect(async () => {
        if (!(await page.getByRole("button", { name: "Close Ask" }).isVisible())) await page.keyboard.press("ControlOrMeta+j");
        await expect(page.getByRole("button", { name: "Close Ask" }), "Ask is docked").toBeVisible({ timeout: 1_000 });
      }).toPass();
      // The pane beside Ask is about 41rem once the rail folds (28 px); while the rail is open it can fall under
      // 36rem, where the header, #work and the page all take 16 px together.
      await check(page, path, (pane) => (pane < 576 ? 16 : 28), off);
    });
  }
  await context.close();
  expect(off, "pages off the edge with Ask docked").toEqual([]);
});
