import { expect, test, type Page } from "@playwright/test";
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

const RFP_PAGES = PAGES.filter((p) => p.startsWith("/rfps/"));

const WIDTHS = [
  { name: "laptop", viewport: { width: 1280, height: 900 }, gutter: 28, ask: false, pages: PAGES },
  { name: "wide monitor", viewport: { width: 1920, height: 1000 }, gutter: 28, ask: false, pages: PAGES },
  { name: "phone", viewport: { width: 390, height: 844 }, gutter: 16, ask: false, pages: PAGES },
  // Ask docked at its widest beside an RFP. The pane left is about 41rem, so every part keeps 28 px together; under
  // 36rem the header, #work and edge-to-edge pages would all take 16 px together (globals.css). Below about 1,190 px
  // Ask opens over the page instead of beside it.
  { name: "Ask docked", viewport: { width: 1280, height: 900 }, gutter: 28, ask: true, pages: RFP_PAGES },
] as const;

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

for (const w of WIDTHS) {
  test(`every page starts on one edge: ${w.name}`, async ({ browser }) => {
    test.setTimeout(w.pages.length * 15_000);
    const context = await browser.newContext({ storageState: E2E.storageState, viewport: w.viewport, reducedMotion: "reduce" });
    await context.addCookies([
      { name: "tsi_rail", value: "expanded", url: E2E.baseURL },
      { name: "tsi_ev_width", value: "560", url: E2E.baseURL },
    ]);
    const page = await context.newPage();
    const off: string[] = [];
    for (const path of w.pages) {
      await test.step(path, async () => {
        const response = await page.goto(path, { waitUntil: "load" });
        expect(response?.status(), `${path} answered`).toBeLessThan(400);
        await expect(page.locator("#main")).toBeVisible();
        if (w.ask) {
          // ⌘J, pressed again until the page has hydrated and takes it (narrow.spec.ts).
          await expect(async () => {
            if (!(await page.getByRole("button", { name: "Close Ask" }).isVisible())) await page.keyboard.press("ControlOrMeta+j");
            await expect(page.getByRole("button", { name: "Close Ask" }), "Ask is docked").toBeVisible({ timeout: 1_000 });
          }).toPass();
        }
        await page.evaluate(() => document.fonts.ready);
        // A streamed page fills in after load: read once its title and content are both on screen.
        let e = await edges(page);
        await expect.poll(async () => ((e = await edges(page)), Number.isFinite(e.content) && Number.isFinite(e.title))).toBe(true);
        // The title and the content both start on the gutter (2 px allowed for a glyph's side bearing).
        if (Math.abs(e.title - w.gutter) > 2) off.push(`${path}: title at ${e.title}px`);
        if (Math.abs(e.content - w.gutter) > 2) off.push(`${path}: content starts at ${e.content}px`);
      });
    }
    await context.close();
    expect(off, `pages off the ${w.gutter}px edge`).toEqual([]);
  });
}
