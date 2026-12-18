import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { checkA11y } from "./axe";
import { findRepeats } from "./norm";

/**
 * The pages people use every day, signed in as the first super admin, each read by axe once its
 * heading shows. Nothing here presses anything that calls a model (teardown.ts holds the run to that),
 * and nothing asserts on counts that move as the fixture grows.
 */
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

// Nothing a page runs may break the enforced script policy (D-110): every refusal the browser reports
// on any page a test opens fails that test.
const refused: string[] = [];
test.beforeEach(async ({ page }) => {
  await page.exposeFunction("e2eRefused", (what: string) => refused.push(what));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { e2eRefused(w: string): void }).e2eRefused(`${e.violatedDirective} ${e.blockedURI} on ${location.pathname}`)));
});
test.afterEach(() => expect(refused.splice(0), "the script policy refused something").toEqual([]));

/** Opens a page and waits for what proves it rendered: its heading inside the main landmark. */
async function visit(page: Page, url: string) {
  const response = await page.goto(url);
  expect(response?.status(), `${url} answered`).toBeLessThan(400);
  await expect(page.locator("#main").getByRole("heading", { level: 1 }).first()).toBeVisible();
  // A track or chip row shows as a select where it wouldn't fit, once the page has measured it.
  await page.waitForFunction(() => !document.querySelector('[data-slot="fit"]:not([data-measured])'));
  // Plan PR 7: every table says a column's usual value once (tests/e2e/norm.ts).
  expect(await findRepeats(page), `${url}: a column repeats one value`).toEqual([]);
}

test("Today", async ({ page }, testInfo) => {
  await visit(page, "/today");
  await checkA11y(page, "/today", testInfo);
});

test("an RFP through its stages", async ({ page }, testInfo) => {
  for (const stage of ["decision", "requirements", "plan", "drafting", "review", "package", "submission"]) {
    await test.step(stage, async () => {
      await visit(page, `/rfps/${SGI}/${stage}`);
      await checkA11y(page, `/rfps/[rfp_id]/${stage}`, testInfo);
    });
  }
});

test("Library: home, a search and one entry", async ({ page }, testInfo) => {
  await visit(page, "/content");
  await checkA11y(page, "/content", testInfo);

  await visit(page, "/content/search?q=security");
  await checkA11y(page, "/content/search", testInfo);

  await visit(page, "/content");
  const entry = page.locator('#main a[href^="/content/"]').filter({ hasNot: page.locator("svg:only-child") });
  const href = await entry.evaluateAll((links) => links.map((a) => a.getAttribute("href")!).find((h) => /^\/content\/[0-9a-z-]{8,}$/i.test(h)));
  expect(href, "the Library home links to at least one entry").toBeTruthy();
  await visit(page, href!);
  await checkA11y(page, "/content/[id]", testInfo);
});

test("the tables that state a norm: Facts, Fields and Library used", async ({ page }) => {
  for (const url of ["/content/facts", `/rfps/${SGI}/extraction`, `/rfps/${SGI}/drafting/library`]) await visit(page, url);
});

test("People, Settings and My feedback", async ({ page }, testInfo) => {
  for (const url of ["/people", "/settings", "/settings/system", "/feedback"]) {
    await visit(page, url);
    await checkA11y(page, url, testInfo);
  }
});

test("approving a retention value warns what it deletes first", async ({ page }, testInfo) => {
  // D-255. Approving is what lets the nightly cleanup delete, so the warning comes before the act, and its way out changes nothing.
  await visit(page, "/policy?group=retention");
  const row = page.locator('[id="retention.review_links_days"]');
  await row.getByRole("button", { name: /^Approve/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Approve/ }).click();
  const warning = page.getByRole("alertdialog", { name: /^Delete unanswered review links after 30 days\?$/ });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("permanently");
  await checkA11y(page, "/policy (retention warning)", testInfo);
  await warning.getByRole("button", { name: "Keep it waiting" }).click();
  await expect(warning).toBeHidden();
  await expect(row.getByRole("button", { name: /^Approve/ })).toBeVisible();
});

test("changing the team's time zone asks first, and keeping it changes nothing", async ({ page }) => {
  // D-255. The team's zone moves everyone's dates, so it reads back before it saves.
  await visit(page, "/settings");
  const zone = page.locator("#team_zone");
  const before = await zone.innerText();
  const other = before.includes("Eastern") ? "Pacific" : "Eastern";
  await zone.click();
  await page.getByRole("option", { name: other, exact: true }).click();
  const ask = page.getByRole("alertdialog", { name: `Change the team's time zone to ${other}?` });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: /^Keep / }).click();
  await expect(ask).toBeHidden();
  await page.reload();
  await expect(page.locator("#team_zone")).toContainText(before.trim());
});

test("Ask opens and closes", async ({ page }, testInfo) => {
  await visit(page, "/today");
  await page.getByRole("button", { name: /^Ask/ }).click();
  const close = page.getByRole("button", { name: "Close Ask" });
  await expect(close).toBeVisible();
  await checkA11y(page, "/today (Ask open)", testInfo);
  await close.click();
  await expect(close).toBeHidden();
});

test("Today's Ask field sends the person's words to Ask", async ({ page }) => {
  // The message never reaches the server, so no model runs: it answers as a turn that couldn't start, and the words come back to Ask's composer.
  const sent: Array<{ message?: string; context?: { path?: string } }> = [];
  await page.route("**/api/ask", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { message: "Ask couldn't start that. Send it again." } });
  });
  await visit(page, "/today");
  const field = page.getByRole("textbox", { name: "Ask about today's work" });
  const close = page.getByRole("button", { name: "Close Ask" });
  // Pressed again until the page has hydrated and takes it.
  await expect(async () => {
    if (!(await close.isVisible())) {
      await field.fill("What needs me first?");
      await field.press("Enter");
    }
    await expect(close).toBeVisible({ timeout: 1_000 });
  }).toPass();
  // One composer on the screen: the field isn't drawn while Ask is open.
  await expect(field).toHaveCount(0);
  await expect.poll(() => sent).toEqual([expect.objectContaining({ message: "What needs me first?", context: expect.objectContaining({ path: "/today" }) })]);
  await expect(page.getByRole("textbox", { name: "Your question" })).toHaveValue("What needs me first?");
  // The press is sent once: Ask carried to RFPs and closed there, Back brings Today's entry, and Ask with it, without a second turn.
  await page.locator('nav a[href="/rfps"]').first().click();
  await expect(page).toHaveURL(/\/rfps\?ask=/);
  await close.click();
  await page.goBack();
  // One Back from RFPs reaches Today: the carry replaced RFPs' entry instead of pushing a second one.
  await expect(page).toHaveURL(/\/today\?.*\bask=/);
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeVisible();
  // A send that did not happen shows nothing on the page, so this one wait is bounded on purpose: a second send would reach the route within it.
  await page.waitForTimeout(1_000);
  expect(sent).toHaveLength(1);
  await close.click();
  await expect(field).toBeVisible();
});

/** A saved conversation, served by the test, whose answer points at Plan & assign four ways: the page alone, its Milestones card by title, a row it doesn't show, and a card by `#`. */
async function askPointingAtPlan(page: Page, conversation: string) {
  const plan = `/rfps/${SGI}/plan`;
  const open = (id: string, path: string, at: { row?: string; card?: string; page?: string; rfp?: string } = {}) => ({ role: "assistant", part: { type: "tool-page_open", toolCallId: id, state: "output-available", input: { path }, output: { ok: true, path, page: at.page ?? "Plan & assign", row: at.row ?? null, card: at.card ?? null, rfp: at.rfp ?? null } } });
  await page.route(`**/api/ask?conversation=${conversation}*`, async (route) => {
    const base = await (await route.fetch({ url: `${E2E.baseURL}/api/ask` })).json();
    const at = "2026-10-28T13:30:00.000Z";
    await route.fulfill({
      json: {
        ...base,
        conversation: { conversation_id: conversation, title: "Where is the tier set", scope: "rfp", rfp_id: SGI, marked_at: null, updated_at: at },
        turns: [{ turn_id: "ask.e2e.1", status: "done", note: null, started_at: at, finished_at: at, replaces_turn_id: null, parts: [{ role: "user", part: { type: "text", text: "Where do I set the tier?" } }, open("c1", plan), open("c2", plan, { card: "Milestones" }), open("c3", plan, { row: "no-such-row" }), open("c4", `${plan}#tasks-h`), open("c5", "/rfps/another-rfp/plan", { rfp: "Harbor RFP 7" }), open("c6", `/rfps/${SGI}/decision`, { page: "Decision", rfp: "SGI RFP 26-26" }), open("c7", `/rfps/${SGI}/decision`, { page: "Decision", card: "No such part", rfp: "SGI RFP 26-26" })] }],
        earlier: false,
        sources: {},
      },
    });
  });
  // The page first, without Ask: on a phone Ask opens as a modal sheet, which takes the page out of the accessibility tree.
  await visit(page, plan);
  await page.goto(`${plan}?ask=${conversation}`);
  // D-330: each button names what it shows, so the four read apart.
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const shows = { page: button("Show on Plan & assign"), milestones: button("Show “Milestones”"), row: button("Show the row"), tasks: button("Show “Proposal gaps and assignments”") };
  for (const b of Object.values(shows)) await expect(b).toBeVisible();
  // A button to another RFP's page names that RFP; one to another page of this RFP doesn't.
  await expect(button("Open Plan & assign for Harbor RFP 7")).toBeVisible();
  await expect(button("Open Decision")).toBeVisible();
  return { shows, main: page.locator("#main") };
}

test("Ask's button to the page the person is on brings what it names into view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const { shows, main } = await askPointingAtPlan(page, "e2e-show-on-plan");
  const milestones = main.getByRole("heading", { name: "Milestones" });

  // Naming no row or card, it brings the page's main act into view, or with none (this RFP is past its tier), the page's first card.
  const first = main.locator("section[aria-labelledby]").first();
  await milestones.scrollIntoViewIfNeeded();
  await expect(first).not.toBeInViewport();
  await shows.page.click();
  await expect(first).toBeInViewport();

  // Naming a card by its title, it brings that card into view.
  await expect(milestones).not.toBeInViewport();
  await shows.milestones.click();
  await expect(milestones).toBeInViewport();

  // Naming a card by `#`, the same.
  const tasks = main.getByRole("heading", { name: "Proposal gaps and assignments" });
  await expect(tasks).not.toBeInViewport();
  await shows.tasks.click();
  await expect(tasks).toBeInViewport();

  // Naming a row the page doesn't show now, it says so rather than lighting something else.
  await shows.row.click();
  await expect(page.getByText("That row is not shown on this page. If the list has a filter, clear the filter and press the button again.")).toBeVisible();

  // Opening another page for a card that page doesn't show, it says so once the page has drawn.
  await page.getByRole("button", { name: "Open “No such part” on Decision", exact: true }).click();
  await expect(page.getByText("“No such part” is not on this page now.")).toBeVisible({ timeout: 15_000 });
});

test("on a phone, what Ask's button names comes into view above the Ask sheet", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  const { shows, main } = await askPointingAtPlan(page, "e2e-show-on-plan-phone");
  const sheet = page.locator('aside[aria-label="Ask"]');
  // The sheet is modal on a phone, so the page under it is out of the accessibility tree: the card is found by its heading's id.
  const milestones = main.locator("#timeline-h");
  await shows.milestones.click();
  await expect(async () => {
    const card = (await milestones.boundingBox())!;
    const top = (await sheet.boundingBox())!.y;
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.y + card.height).toBeLessThanOrEqual(top);
    // Nothing of the page's own (the RFP's pinned tabs) covers it; only the sheet's backdrop is over it.
    const over = await milestones.evaluate((h) => {
      const r = h.getBoundingClientRect();
      const hit = document.elementsFromPoint(r.left + 4, r.top + r.height / 2).find((e) => document.getElementById("main")!.contains(e));
      return !!hit && h.contains(hit);
    });
    expect(over).toBe(true);
  }).toPass();

  // The room made at the page's foot goes once the sheet closes.
  const lifted = await milestones.evaluate((h) => {
    let p = h.parentElement;
    while (p && !(getComputedStyle(p).overflowY === "auto" && p.scrollHeight > p.clientHeight)) p = p.parentElement;
    p?.setAttribute("data-e2e-foot", "");
    return p?.style.paddingBottom ?? null;
  });
  expect(lifted).toMatch(/px$/);
  await page.getByRole("button", { name: "Close Ask" }).click();
  await expect.poll(() => page.locator("[data-e2e-foot]").evaluate((p) => p.style.paddingBottom)).toBe("");
});

test.describe("a review link, signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the reviewer's page", async ({ page }, testInfo) => {
    const path = fs.readFileSync(E2E.reviewLinkFile, "utf8").trim();
    expect(path).toMatch(/^\/r\/[\w-]+$/);
    const response = await page.goto(path);
    expect(response?.status()).toBeLessThan(400);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await checkA11y(page, "/r/[token]", testInfo);
  });
});
