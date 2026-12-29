import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { open, PAGES, settle, SGI } from "./every-page";
import { pasteTraining } from "./answer-table";
import { findBreaks, type Break } from "./overflow";

/**
 * Every page at the narrowest pane it gets: Ask docked at its widest beside it (a 1,280 px window,
 * dock at 560 px, the rail folded by DESIGN.md rule 5, about 658 px of page inside the inset work panel; the live page beside Ask at full size is 480),
 * and a phone. Nothing may scroll sideways, paint over its neighbour or lose its words at an edge
 * (overflow.ts says what counts). The fixture carries worst-case rows for this (seed-worst-case.ts):
 * buyers' long names, deadlines on the longest zone names, a long person's name.
 *
 * A page that fails names the box and the words. The fix is in the layout (wrap, truncate on purpose,
 * drop a column with `hide`), never a wider pane or `data-overflow-ok` on something a person reads.
 */
const PANES = [
  { name: "Ask docked", viewport: { width: 1280, height: 900 }, ask: true },
  { name: "phone", viewport: { width: 390, height: 844 }, ask: false },
] as const;

const say = (url: string, b: Break) => `${url}: ${b.kind} by ${b.by}px at ${b.where}${b.text ? ` ("${b.text}")` : ""}`;

for (const pane of PANES) {
  test(`every page fits its pane: ${pane.name}`, async ({ browser }) => {
    test.setTimeout(PAGES.length * 15_000);
    const context = await browser.newContext({ storageState: E2E.storageState, viewport: pane.viewport, reducedMotion: "reduce" });
    // The widest dock and the rail open: the least room the page ever gets beside Ask.
    await context.addCookies([
      { name: "tsi_ev_width", value: "560", url: E2E.baseURL },
      { name: "tsi_rail", value: "expanded", url: E2E.baseURL },
    ]);
    const page = await context.newPage();
    // Library entry and intake item pages: the first of each the lists link to.
    await open(page, "/content");
    const entry = await page.locator('#main a[href^="/content/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!).find((h) => /^\/content\/[0-9a-z-]{8,}$/i.test(h)));
    await open(page, "/intake");
    const intake = await page.locator('#main a[href^="/intake/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!).find((h) => /^\/intake\/[0-9a-z-]{8,}$/i.test(h)));
    const broke: string[] = [];
    for (const path of [...PAGES, ...(entry ? [entry] : []), ...(intake ? [intake] : [])]) {
      await test.step(path, async () => {
        await open(page, path);
        if (pane.ask) {
          // ⌘J, as a person docks it; by a key it opens with no motion. Pressed again until the page has hydrated and takes it.
          await expect(async () => {
            if (!(await page.getByRole("button", { name: "Close Ask" }).isVisible())) await page.keyboard.press("ControlOrMeta+j");
            await expect(page.getByRole("button", { name: "Close Ask" }), "Ask is docked").toBeVisible({ timeout: 1_000 });
          }).toPass();
          await settle(page);
        }
        broke.push(...(await findBreaks(page)).map((b) => say(path, b)));
      });
    }
    await context.close();
    expect(broke, "pages that break at this width").toEqual([]);
  });
}

// Today's Ask field: under the queue on a phone, one line, whole and inside the pane; not drawn beside docked Ask, so the screen has one composer.
test("Today's Ask field at the narrowest panes", async ({ browser }) => {
  for (const pane of PANES) {
    const context = await browser.newContext({ storageState: E2E.storageState, viewport: pane.viewport, reducedMotion: "reduce" });
    await context.addCookies([
      { name: "tsi_ev_width", value: "560", url: E2E.baseURL },
      { name: "tsi_rail", value: "expanded", url: E2E.baseURL },
    ]);
    const page = await context.newPage();
    await open(page, "/today");
    const field = page.getByRole("textbox", { name: "Ask about today's work" });
    await expect(field, pane.name).toBeVisible();
    if (pane.ask) {
      await expect(async () => {
        if (!(await page.getByRole("button", { name: "Close Ask" }).isVisible())) await page.keyboard.press("ControlOrMeta+j");
        await expect(page.getByRole("button", { name: "Close Ask" }), "Ask is docked").toBeVisible({ timeout: 1_000 });
      }).toPass();
      await expect(field, "not drawn beside docked Ask").toHaveCount(0);
    } else {
      const box = (await field.boundingBox())!;
      const send = (await page.locator("[data-ask-foot]").getByRole("button", { name: "Send to Signet" }).boundingBox())!;
      expect(box.height, "one line").toBeLessThanOrEqual(40);
      expect(box.x + box.width, "inside the pane").toBeLessThanOrEqual(pane.viewport.width);
      expect(send.y >= box.y && send.y + send.height <= box.y + box.height && send.x + send.width <= box.x + box.width, "Send sits inside the field").toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "no sideways scroll").toBe(true);
      expect((await findBreaks(page)).map((b) => say("/today", b))).toEqual([]);
    }
    await context.close();
  }
});

// A missing record renders the not-found page by a rewrite (proxy.ts); its shell must hydrate under the address in the bar, Ask's query included.
test("a dead address with Ask open hydrates without an error", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "tsi_ev_width", value: "560", url: E2E.baseURL }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/status of 404/.test(m.text()) && errors.push(m.text()));
  const response = await page.goto("/content/00000000-0000-4000-8000-000000000000?ask=new");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "There is nothing at this address" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close Ask" })).toBeVisible();
  await settle(page);
  await context.close();
  expect(errors, "errors on the not-found page").toEqual([]);
});

// Rule 4: the stage bar folds only as far as its pane needs. At 1,280 with the rail open the stage on
// screen and the stage the RFP is in keep their labels; on a phone the stage and the view on screen are scrolled into view.
test("the stage bar keeps the labels that say where you are", async ({ browser }) => {
  const wide = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  await wide.addCookies([{ name: "tsi_rail", value: "expanded", url: E2E.baseURL }]);
  const page = await wide.newPage();
  await open(page, `/rfps/${SGI}/requirements`);
  const stages = page.getByRole("navigation", { name: "Stages" });
  await expect(stages.locator('[aria-current="page"]'), "the stage on screen").toHaveText(/\S/);
  await expect(stages.locator("a", { has: page.getByRole("img", { name: "current stage" }) }), "the stage the RFP is in").toHaveText(/[A-Za-z]{3,}/);
  await wide.close();

  const phone = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const small = await phone.newPage();
  await open(small, `/rfps/${SGI}/decision`);
  for (const nav of [small.getByRole("navigation", { name: "Stages" }), small.getByRole("navigation", { name: /views$/ })]) {
    const tab = nav.locator('[aria-current="page"]');
    await expect(async () => {
      const [n, t] = await Promise.all([nav.boundingBox(), tab.boundingBox()]);
      expect(t!.x, "the tab on screen starts inside its row").toBeGreaterThanOrEqual(n!.x - 1);
      expect(t!.x + t!.width, "the tab on screen ends inside its row").toBeLessThanOrEqual(n!.x + n!.width + 1);
    }).toPass({ timeout: 5_000 });
  }
  await phone.close();
});

// Rule 3 and the RFP frame (D-289): the move is quiet words on the page it names, keeping its room, so the frame stands still from
// one view of a stage to the next. Rule 16: a view's act sits in its own toolbar, never on a row above the stage's tabs.
test("the RFP frame holds still across a stage's views", async ({ browser }) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 600, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 700 }]) {
    const context = await browser.newContext({ storageState: E2E.storageState, viewport, reducedMotion: "reduce" });
    await context.addCookies([{ name: "tsi_rail", value: "expanded", url: E2E.baseURL }]);
    const page = await context.newPage();
    for (const [stage, views] of [
      ["Plan & assign", ["plan", "qa"]],
      ["Draft", ["drafting", "review/approve", "drafting/library"]],
      ["Review", ["review", "review/final-qa"]],
    ] as const) {
      const tops: Array<[string, number]> = [];
      for (const view of views) {
        await open(page, `/rfps/${SGI}/${view}`);
        const box = await page.getByRole("navigation", { name: `${stage} views` }).boundingBox();
        tops.push([view, Math.round(box!.y)]);
      }
      expect(new Set(tops.map(([, y]) => y)).size, `${stage}'s tab row at ${viewport.width}: ${JSON.stringify(tops)}`).toBe(1);
    }

    await open(page, `/rfps/${SGI}/review`);
    const [stages, tabs] = await Promise.all([page.getByRole("navigation", { name: "Stages" }).boundingBox(), page.getByRole("navigation", { name: "Review views" }).boundingBox()]);
    // Nothing a person presses sits between the stages and the stage's tabs, and the tabs' own row holds only tabs.
    const between = await page.evaluate(
      ([top, bottom]) =>
        [...document.querySelectorAll<HTMLElement>("#main button, #main a, #main input")]
          .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("nav"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.bottom > top + 1 && r.top < bottom - 1;
          })
          .map((el) => el.textContent?.trim() || el.getAttribute("aria-label") || el.tagName),
      [stages!.y + stages!.height, tabs!.y + tabs!.height] as const,
    );
    expect(between, `acts on the stage bar's rows at ${viewport.width}`).toEqual([]);
    const ask = page.getByRole("button", { name: "Ask an expert" });
    if (await ask.count()) expect((await ask.boundingBox())!.y, "Ask an expert sits under the tabs, in the list's toolbar").toBeGreaterThanOrEqual(tabs!.y + tabs!.height);
    await context.close();
  }
});

// D-290, D-294, D-332: the header is the name, then its chips on a second row, the deadline in words with both clocks on hover, and no
// facts line. Once the work scrolls the header tucks away at every width and the top bar's crumb takes the RFP's name.
test("the RFP header tucks away and the top bar takes its name", async ({ browser }) => {
  for (const viewport of [{ width: 1024, height: 768 }, { width: 1280, height: 900 }, { width: 600, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ storageState: E2E.storageState, viewport, reducedMotion: "reduce" });
    const page = await context.newPage();
    await open(page, `/rfps/${SGI}/requirements`);
    const title = page.locator("[data-rfp-title]");
    const name = (await title.getAttribute("title"))!;
    const header = page.locator('[data-tour="rfp-header"]');
    await expect(header.locator("[data-deadline]").or(header.getByText("No deadline yet")).first(), `the deadline at ${viewport.width}`).toBeVisible();
    await expect(header.getByText(/Owner:|Decision:/), `no facts line at ${viewport.width}`).toHaveCount(0);
    const crumb = page.locator('header [aria-current="page"]');
    const view = await crumb.innerText();
    await expect(crumb, `the crumb names the view while the header shows at ${viewport.width}`).not.toHaveText(name, { useInnerText: true });

    // Below 576px the header stays and the name scrolls away with the work; from 576px it folds.
    if (viewport.width < 576) {
      // D-354: on a phone the name may take three lines, so the fixture's name shows whole, and the deadline and Your next step
      // share one line under it: two rows, never three. The top bar still takes the name over once both have scrolled away.
      const lines = await title.evaluate((h) => Math.round(h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)));
      expect(lines, `the name takes three lines at most at ${viewport.width}`).toBeLessThanOrEqual(3);
      // The fixture's name (65 letters) fits three lines on a 390 phone; at 320 a name that long may end in "…".
      if (viewport.width >= 390) expect(await title.evaluate((h) => h.scrollHeight <= h.clientHeight + 1), `the name is not cut at ${viewport.width}`).toBe(true);
      const row = header.locator("[data-rfp-facts-row]");
      // Centres, not tops: the row centres its parts, and a part shorter than the chip sits lower on the same line.
      const mids = await row.evaluate((r) => [...r.children].map((c) => c.getBoundingClientRect()).filter((b) => b.height > 0 && b.width > 1).map((b) => b.top + b.height / 2));
      expect(Math.max(...mids) - Math.min(...mids), `the deadline and Your next step share one line at ${viewport.width}`).toBeLessThan(6);
      expect(await header.evaluate((h) => h.scrollWidth <= h.clientWidth + 1), `nothing in the header runs off the side at ${viewport.width}`).toBe(true);
      await title.hover();
      await page.mouse.wheel(0, 600);
    }
    else {
      await page.locator("tbody tr").first().hover();
      await expect(async () => {
        await page.mouse.wheel(0, 200);
        await expect(page.locator("[data-condensed]")).toHaveCount(1, { timeout: 1_000 });
      }).toPass();
      await expect(title, `the name folds away at ${viewport.width}`).toBeHidden();
    }
    if (viewport.width < 640) await expect(crumb, `on a phone the one crumb takes the RFP's name`).toHaveText(name, { useInnerText: true });
    else {
      // Wider, the RFP's own crumb takes its full name and the last crumb keeps the page's, so the name never shows twice.
      await expect(page.locator("header nav[aria-label=Breadcrumb] a", { hasText: name }), `the RFP's crumb takes its name at ${viewport.width}`).toBeVisible();
      await expect(crumb, `the last crumb keeps the page's name at ${viewport.width}`).toHaveText(view, { useInnerText: true });
    }
    await context.close();
  }
});

// tables.md › Phone row (D-449, E-36): on a phone Plan's task table keeps only the name; Due, Owner and Status come under it in
// one line, each whole. A fixed-width cell beside the name cut the owner to "InfoSec e…".
test("Plan's phone row keeps the owner and status whole under the task name", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page, `/rfps/${SGI}/plan`);
  const table = page.getByRole("table", { name: /^Tasks with owner/ });
  const heads = await table.locator("thead th").evaluateAll((ths) => ths.filter((th) => getComputedStyle(th).display !== "none").length);
  expect(heads, "only the name's column stays; More ends the name's line").toBe(1);
  const rows = table.locator("tbody tr[data-row]");
  expect(await rows.count(), "the fixture's plan has tasks").toBeGreaterThan(0);
  for (const row of await rows.all()) {
    await expect(row.getByRole("button", { name: /^More for / }).filter({ visible: true }), "More sits on the name's line").toHaveCount(1);
    const under = row.locator('[data-slot="table-under"]');
    await expect(under).toBeVisible();
    await expect(under.getByText(/^Due /)).toBeVisible();
    expect(await under.getByRole("combobox").count(), "owner and status pick under the name").toBe(2);
    const cut = await under.evaluate((u) =>
      [...u.querySelectorAll<HTMLElement>("span")].filter((s) => s.getClientRects().length > 0 && s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent),
    );
    expect(cut, "nothing under the name is cut").toEqual([]);
  }
  await context.close();
});

// D-449 (Design): on a touch screen each picker under the name is a 44 px press area, and no two press areas come closer than 8 px.
test("Plan's phone row gives each picker a 44 px press area, 8 px apart", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page, `/rfps/${SGI}/plan`);
  const rows = page.getByRole("table", { name: /^Tasks with owner/ }).locator("tbody tr[data-row]");
  for (const row of await rows.all()) {
    const boxes = await row.locator('[data-slot="table-under"]').getByRole("combobox").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    expect(boxes.length).toBe(2);
    for (const b of boxes) expect(b.height, "a 44 px press area").toBeGreaterThanOrEqual(44);
    const [a, b] = boxes;
    // Apart across when they share a line, apart down when one is under the other.
    const across = Math.max(b.left - a.right, a.left - b.right);
    const down = Math.max(b.top - a.bottom, a.top - b.bottom);
    expect(Math.max(across, down), "at least 8 px between the two pickers").toBeGreaterThanOrEqual(8);
    // A task name that goes to its page (#974) is a 44 px tall press of its own, at least 8 px short of More.
    const name = row.locator("td").first().getByRole("link");
    if (await name.count()) {
      const n = await name.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
      const more = await row.getByRole("button", { name: /^More for / }).filter({ visible: true }).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
      expect(n.height, "the task name's press area is 44 px tall").toBeGreaterThanOrEqual(44);
      expect(more.left - n.right, "at least 8 px between the task name and More").toBeGreaterThanOrEqual(8);
    }
  }
  await context.close();
});

test("the table bar on a phone gives each button a 44 px press area, 8 px apart, and wraps as groups (D-463)", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  const table = await pasteTraining(page);
  await table.locator("td", { hasText: "Compliance" }).click();
  const bar = page.getByRole("toolbar", { name: "Table" });
  await expect(bar.getByRole("button", { name: "Merge cells" })).toBeVisible();
  const boxes = await bar.getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  expect(boxes.length).toBe(7);
  const frame = await bar.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  for (const b of boxes) {
    expect(b.height, "a 44 px press area").toBeGreaterThanOrEqual(44);
    expect(b.width, "a 44 px press area").toBeGreaterThanOrEqual(44);
    expect(b.right, "inside the bar, which wraps rather than scrolls").toBeLessThanOrEqual(frame.right + 0.5);
  }
  for (let i = 1; i < boxes.length; i++) {
    const [a, b] = [boxes[i - 1], boxes[i]];
    const across = Math.max(b.left - a.right, a.left - b.right);
    const down = Math.max(b.top - a.bottom, a.top - b.bottom);
    expect(Math.max(across, down), "at least 8 px between buttons").toBeGreaterThanOrEqual(8);
  }
  await context.close();
});

// D-412 (Design): on a touch screen each form row's main button and More are 44 px press areas, at least 8 px apart,
// and so are the form's buttons on the expert's link: Download, I cannot fill this in, and Upload completed copy.
test("a form's buttons are 44 px press areas, 8 px apart, on the work list and the expert's link", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page, "/rfps");
  const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
  await open(page, `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements?filter=artifacts`);
  const apart = (a: DOMRect, b: DOMRect) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
  const presses = async (scope: import("@playwright/test").Locator, names: RegExp) => {
    const boxes = await scope.getByRole("button", { name: names }).filter({ visible: true }).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    for (const b of boxes) expect(b.height, "a 44 px press area").toBeGreaterThanOrEqual(44);
    for (let i = 1; i < boxes.length; i++) expect(apart(boxes[i - 1], boxes[i]), "at least 8 px between two presses").toBeGreaterThanOrEqual(8);
    return boxes.length;
  };
  // Every state the seed makes (seed-forms.ts): Use this copy, Send…, Link to the RFP…, and More on each of the six rows.
  // Copy reminder shows only to the person who sent the form (Joana in the seed), so the signed-in check sees none.
  const MAIN = /^(Use this copy|Copy reminder|Remind again|Send…|Link to the RFP…|More for .+)$/;
  let seen = 0;
  for (const row of await page.locator("li[data-row]").all()) seen += await presses(row, MAIN);
  for (const name of ["Use this copy", "Send…", "Link to the RFP…"]) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(seen, "three main buttons and six More buttons").toBe(9);

  await context.close();

  // The expert is not signed in to Signet: a signed-in writer sees the link but cannot answer on it.
  const expert = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 400, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const link = await expert.newPage();
  await open(link, fs.readFileSync(E2E.formLinkFile, "utf8").trim());
  await link.getByRole("link", { name: "Vendor Information Form" }).click();
  const download = await link.getByRole("link", { name: /^Download / }).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  const cannot = await link.getByRole("button", { name: "I cannot fill this in" }).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  const upload = await link.getByRole("button", { name: "Upload completed copy" }).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
  for (const b of [download, cannot, upload]) expect(b.height, "a 44 px press area").toBeGreaterThanOrEqual(44);
  expect(apart(download, cannot), "at least 8 px between Download and I cannot fill this in").toBeGreaterThanOrEqual(8);
  expect(apart(cannot, upload), "at least 8 px between I cannot fill this in and Upload").toBeGreaterThanOrEqual(8);
  await expert.close();
});

// D-449: on a touch screen at 400 the (i) beside "No department" is a 44 px press area with at least 8 px to
// any other press area, and the Departments count line keeps its noun on one line.
test("People's (i) beside No department is a 44 px press area, 8 px from the next", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page, "/people");
  const tips = page.getByRole("button", { name: /^About .+'s department$/ }).filter({ visible: true });
  expect(await tips.count(), "the fixture has someone listed in no department").toBeGreaterThan(0);
  for (const tip of await tips.all()) {
    const near = await tip.evaluate((me) => {
      const r = me.getBoundingClientRect();
      const others = [...document.querySelectorAll<HTMLElement>('a[href], button, [role="combobox"], input, select, textarea')].filter(
        (el) => el !== me && !el.contains(me) && !me.contains(el) && el.getClientRects().length > 0,
      );
      const gaps = others.map((el) => {
        const o = el.getBoundingClientRect();
        return Math.max(o.left - r.right, r.left - o.right, o.top - r.bottom, r.top - o.bottom);
      });
      const i = gaps.indexOf(Math.min(...gaps));
      const o = others[i];
      return { height: r.height, width: r.width, gap: gaps[i], next: o ? `${o.tagName} ${o.getAttribute("aria-label") ?? o.textContent?.slice(0, 40)}` : "" };
    });
    expect(near.height, "a 44 px press area").toBeGreaterThanOrEqual(44);
    expect(near.width, "a 44 px press area").toBeGreaterThanOrEqual(44);
    expect(near.gap, `at least 8 px to the next press area (${near.next})`).toBeGreaterThanOrEqual(8);
  }
  const meta = page.getByText(/^\d+ (of \d+ )?departments?\b/).first();
  await expect(meta).toBeVisible();
  expect((await meta.boundingBox())!.height, "the count line stays one line").toBeLessThanOrEqual(24);
  await context.close();
});
