import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";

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
  await expect(registry.locator('[data-slot="table-norms"]')).toHaveText("Proof is Verified unless the row says Needs verification");
  // A long value wraps whole rather than lose its end.
  const certs = registry.locator("tr", { hasText: "Certifications" });
  await expect(certs.getByText(/HITRUST aligned/).first()).toBeVisible();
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
  const show = page.getByRole("button", { name: /^Show the list · \d+$/ });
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
  await page.getByRole("link", { name: "Full record" }).click();
  await expect(page.getByRole("button", { name: "Record trust decision" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy answer" })).toHaveCount(0);
  await page.getByRole("button", { name: "More for this entry" }).click();
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy answer" })).toBeVisible();
  await page.context().close();
});

test("on a phone, the RFP header's acts start at the page's left edge", async ({ browser }) => {
  const page = await phone(browser, `/rfps/${SGI}/requirements`);
  const header = page.locator('[data-tour="rfp-header"]');
  // The acts follow the last chip on its line when they fit, else start a line of their own at the name's edge: never pushed right.
  const place = await header.locator("[data-rfp-acts]").evaluate((acts) => {
    const box = acts.getBoundingClientRect();
    const name = document.querySelector("[data-rfp-title]")!.getBoundingClientRect();
    const before = acts.previousElementSibling ?? acts.parentElement!.previousElementSibling;
    const last = (before?.lastElementChild ?? before)!.getBoundingClientRect();
    return { x: box.x, nameX: name.x, sameLine: Math.abs(box.top - last.top) < box.height, gap: box.x - last.right };
  });
  if (place.sameLine) expect(place.gap, "the acts sit right after the chips").toBeLessThan(16);
  else expect(Math.round(place.x), "the acts line up with the name").toBe(Math.round(place.nameX));
  await page.context().close();
});
