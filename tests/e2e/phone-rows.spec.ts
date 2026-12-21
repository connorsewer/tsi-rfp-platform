import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { settle } from "./every-page";

/**
 * UI review PR 10: phone layouts. At 400 px each page reads as phone rows and keeps one left edge: Policy and Facts as
 * stacked rows with the norm said once, To review with the open entry first, the entry's Answer band on one row,
 * and the RFP header's acts from the left edge.
 */
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const PHONE = { width: 400, height: 860 };

async function phone(browser: import("@playwright/test").Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: PHONE, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load" });
  await expect(page.locator("#main")).toBeVisible();
  return page;
}

test("on a phone, Facts and Policy are phone rows that say the norm once", async ({ browser }) => {
  const facts = await phone(browser, "/content/facts");
  const registry = facts.getByRole("table", { name: "Facts registry" });
  await expect(registry.locator("thead"), "no header row on a phone").toBeHidden();
  // L-34: one fact has an expert, so the experts differ: no line says one, and each row names its own (D-554).
  await expect(registry.locator('[data-slot="table-norms"]')).toHaveText("Proof is Verified unless the row says Needs verification", { useInnerText: true });
  await expect(registry.locator("tr", { hasText: "Clearlake acquisitions" }).getByText("Expert not set", { exact: true })).toBeVisible();
  // A long value wraps whole rather than lose its end.
  const certs = registry.locator("tr", { hasText: "Certifications" });
  await expect(certs.getByText(/ISO 27001 aligned \(not certified\)/).first()).toBeVisible();
  await facts.context().close();

  const policy = await phone(browser, "/policy");
  const values = policy.getByRole("table", { name: /Policy values/ });
  await expect(values.locator("thead")).toBeHidden();
  const row = values.locator("tbody tr", { hasText: "How confident Signet must be" });
  await expect(row.getByText("Approver: Nikki Parker")).toBeVisible();
  // A group heading spans the phone's width, not a shrunk table's.
  const group = values.locator('[data-slot="table-group-row"]').first();
  const [g, t] = await Promise.all([group.boundingBox(), values.boundingBox()]);
  expect(Math.round(g!.width), "the group heading's width").toBe(Math.round(t!.width));
  await policy.context().close();
});

test("on a phone, To review opens on the entry and folds the queue", async ({ browser }) => {
  const page = await phone(browser, "/content/review");
  const queue = page.locator('[aria-label="Review queue"] ol');
  await expect(queue, "the queue is on the page").toHaveCount(1);
  await expect(queue, "the queue is folded").toBeHidden();
  const show = page.getByRole("button", { name: "Show the list", exact: true });
  await expect(show).toBeVisible();
  await expect(page.getByRole("heading", { name: "Answer" }), "the answer starts on the first screen").toBeInViewport();
  await show.click();
  await expect(queue).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide the list" })).toHaveAttribute("aria-expanded", "true");
  // Opening another entry from the list folds it again, so that entry's answer starts on the first screen too.
  const before = page.url();
  await queue.locator("li a").nth(1).click();
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(queue).toBeHidden();

  // The entry's own page: the Answer band holds the decision, and Edit and Copy answer wait in More.
  // To review draws the same Answer card, with its own decision and its own More (without Edit), so every check
  // below also passes on To review: wait until the entry's page is the one on screen. The entry's page is slowed
  // here so the test fails every time if that wait goes (on a busy runner it failed now and then).
  const full = page.getByRole("link", { name: "Full record" });
  const entry = (await full.getAttribute("href"))!;
  await page.route((url) => url.pathname === entry, async (route) => {
    await new Promise((done) => setTimeout(done, 1_500));
    await route.fallback();
  });
  await full.click();
  await expect.poll(() => new URL(page.url()).pathname, "the entry's own page").toBe(entry);
  await expect(page.getByRole("button", { name: "Record trust decision" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy answer" })).toHaveCount(0);
  await page.getByRole("button", { name: "More for this entry" }).click();
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy answer" })).toBeVisible();
  await page.context().close();
});

test("on a phone, the RFP header is the name with More beside it, then the deadline and Your next step (D-332, D-354)", async ({ browser }) => {
  const page = await phone(browser, `/rfps/${SGI}/requirements`);
  const header = page.locator('[data-tour="rfp-header"]');
  const title = header.locator("[data-rfp-title]");
  const more = header.getByRole("button", { name: "More for this RFP" });
  // More sits on the name's first line, at the right; the name keeps three lines at most (D-354).
  const [name, dots] = [(await title.boundingBox())!, (await more.boundingBox())!];
  expect(Math.abs(dots.y - name.y), "More is on the name's row").toBeLessThan(name.height);
  expect(dots.x, "More is right of the name").toBeGreaterThanOrEqual(name.x + name.width - 1);
  const lines = await title.evaluate((h) => Math.round(h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)));
  expect(lines, "the name takes three lines at most").toBeLessThanOrEqual(3);
  // Tier, line of business, The RFP and Export fold into More; the deadline stays in the header.
  await expect(header.locator("[data-deadline]")).toBeVisible();
  await expect(header.locator("[data-rfp-facts]")).toBeHidden();
  await expect(header.getByRole("button", { name: "Export" })).toBeHidden();
  const full = (await title.getAttribute("title"))!;
  await more.click();
  const menu = page.getByRole("menu");
  // The full name the header clamps is More's first line.
  await expect(menu.getByText(full, { exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "The RFP" })).toBeVisible();
  await page.context().close();
});

test("from 1280 down to 800 the RFP header stays two rows and Export has one home (D-332)", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 1280, height: 700 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(`/rfps/${SGI}/requirements`, { waitUntil: "load" });
  // A press on More before the page hydrates opens nothing, so wait for it first.
  await settle(page);
  const header = page.locator('[data-tour="rfp-header"]');
  const title = header.locator("[data-rfp-title]");
  const deadline = header.locator("[data-deadline]");
  for (const width of [1280, 1100, 1024, 900, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    // The name is row 1; the deadline (and Your next step beside it) is row 2, whatever folds.
    const [name, chip] = [(await title.boundingBox())!, (await deadline.boundingBox())!];
    expect(chip.y, `the deadline is under the name at ${width}`).toBeGreaterThanOrEqual(name.y + name.height - 1);
    const facts = header.locator("[data-rfp-facts]");
    expect((await facts.boundingBox())!.y, `tier sits on the deadline's row at ${width}`).toBeLessThan(chip.y + chip.height);
    // Export is either in the header or in More, never both and never neither. The header folds after
    // it measures the new width, so the check is asked again until that has settled.
    const more = header.getByRole("button", { name: "More for this RFP" });
    const menu = page.getByRole("menu");
    const homes = async () => {
      const inline = await header.locator("[data-export]").isVisible();
      await more.click();
      // Read the menu once it is open: an Escape sent before it opens is lost and leaves the menu open.
      await expect(menu).toBeVisible();
      const folded = await menu.getByText("Export", { exact: true }).isVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      return `inline ${inline}, in More ${folded}`;
    };
    await expect.poll(homes, { message: `Export shows once at ${width}`, timeout: 5_000 }).toMatch(/^inline (true, in More false|false, in More true)$/);
  }
  await context.close();
});
