import { expect, test, type Locator, type Page } from "@playwright/test";
import { open } from "./every-page";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * D-522 (D-100, D-204): Accept, Reject and Keep wait six seconds with Undo before they are written. A move keeps
 * Undo; a press that can write writes the held act first, so the two land in the order pressed. seed-held.ts gives
 * the RFP two answer changes and one best guess. Reject is an act, so these run as the second super admin
 * (second-person.ts).
 */
test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ storageState: JOANNA });
async function document(page: Page) {
  await open(page, "/rfps");
  await page.getByRole("link", { name: /Held Undo Water District/ }).first().click();
  await page.waitForURL(/\/rfps\/[^/]+/);
  const rfp = new URL(page.url()).pathname.split("/")[2];
  await open(page, `/rfps/${rfp}/drafting/document`);
  return rfp;
}
const toast = (page: Page) => page.locator("[data-sonner-toast][data-front=true]");
// The clock stops at the first press, so a slow runner's Undo never lands after the six seconds.
test.beforeEach(({ page }) => page.clock.install());
const stopTime = (page: Page) => page.clock.pauseAt(Date.now() + 1_000);
/** Presses with the clock stopped, then moves it a little: a toast is drawn from a timer, which a stopped clock never runs. */
async function pressStopped(page: Page, button: Locator) {
  await stopTime(page);
  await button.click();
  await page.clock.runFor(100);
}
async function reload(page: Page) {
  await page.clock.resume();
  await page.reload();
}

for (const width of [1280, 400]) {
  test(`at ${width} px: Accept waits with Undo, a move keeps it, and Undo leaves the change waiting`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await document(page);
    const accept = page.getByRole("button", { name: "Accept", exact: true }).first();
    await accept.scrollIntoViewIfNeeded();
    const before = await page.getByRole("button", { name: "Accept", exact: true }).count();
    await pressStopped(page, accept);
    await expect(toast(page)).toContainText("Change accepted");
    await expect(page.getByText("Accepting. Undo keeps the answer as it is.")).toBeVisible();
    // J only moves: Undo stays.
    await page.locator("body").press("j");
    await expect(toast(page).getByRole("button", { name: "Undo" })).toBeVisible();
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveCount(before);
    // Nothing was written: the change still waits after a fresh read.
    await reload(page);
    await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveCount(before);
  });
}

test("Keep on a best guess waits with Undo, and Undo keeps the guess waiting", async ({ page }) => {
  await document(page);
  const keep = page.getByRole("button", { name: "Keep", exact: true }).first();
  await keep.scrollIntoViewIfNeeded();
  await pressStopped(page, keep);
  await expect(toast(page)).toContainText("Kept as your edit");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await reload(page);
  await expect(page.getByRole("button", { name: "Keep", exact: true })).toHaveCount(1);
});

/**
 * A press held down for a moment, as a person presses. The held act is written on click, not on pointerdown: a write
 * on pointerdown refreshes the page while the button is down, the next card moves up under the pointer, and the
 * press is lost. The mouse stays down until
 * the card would have moved.
 */
async function slowPress(page: Page, name: string) {
  // The last one: for a moment after a write the card above can show its old button again.
  const button = page.getByRole("button", { name, exact: true }).last();
  const box = await button.boundingBox();
  if (!box) throw new Error(`No ${name} button to press.`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Hold until the button moves out from under the pointer, or 1.5 seconds pass. With the write on click, it stays.
  const underPointer = async () => {
    const now = await button.boundingBox();
    return !!now && Math.abs(now.y + now.height / 2 - (box.y + box.height / 2)) < now.height / 2;
  };
  await expect.poll(underPointer, { timeout: 1_500 }).toBe(false).catch(() => undefined);
  await page.mouse.up();
}

// An Accept queues the answer's checks, which no browser check may do (teardown.ts), so the order is shown with two Rejects.
// The window is tall so the page does not scroll: a scrolled page holds the card under the pointer and hides a lost press.
test("Reject, then Reject another change at once: the first is written now, and Undo still takes back the second", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await document(page);
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(2);
  const first = page.getByRole("button", { name: "Reject", exact: true }).first();
  await first.scrollIntoViewIfNeeded();
  await pressStopped(page, first);
  await expect(toast(page)).toContainText("Change rejected");
  // A press that writes writes the held Reject now: the clock is stopped, so its six seconds never end.
  await slowPress(page, "Reject");
  await expect(page.getByText("Rejecting. Undo keeps the change waiting.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
  // One second on, well inside the six: the first Reject's toast finishes leaving, so the toast in front is the second's.
  await page.clock.runFor(1_000);
  // Read on another device, so this page's held Reject stays held: the first is already on the record.
  const elsewhere = await browser.newContext({ storageState: JOANNA });
  const other = await elsewhere.newPage();
  await open(other, page.url());
  await expect(other.getByRole("button", { name: "Reject", exact: true })).toHaveCount(1);
  await elsewhere.close();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await reload(page);
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(1);
});

/** The page's own reads after a press. The answer to a press carries the page, so asking for it again makes every press wait for two. */
function pageReads(page: Page) {
  const reads: string[] = [];
  const path = new URL(page.url()).pathname;
  page.on("request", (q) => {
    if (q.method() === "GET" && new URL(q.url()).pathname === path && !q.headers()["next-router-prefetch"]) reads.push(q.url());
  });
  return reads;
}

test("a held Reject, once written, does not ask for the page a second time", async ({ page }) => {
  await document(page);
  const reject = page.getByRole("button", { name: "Reject", exact: true });
  const before = await reject.count();
  const reads = pageReads(page);
  await reject.first().scrollIntoViewIfNeeded();
  await reject.first().click();
  await expect(toast(page)).toContainText("Change rejected");
  const written = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/drafting/document"));
  await page.clock.runFor(6_100);
  await (await written).finished();
  await expect(reject).toHaveCount(before - 1);
  await expect(page.getByText("Rejecting. Undo keeps the change waiting.")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(reads).toEqual([]);
});

test("Send back on the Draft page shows the answer sent back without asking for the page a second time", async ({ page }) => {
  const rfp = await document(page);
  await open(page, `/rfps/${rfp}/drafting`);
  await page.locator("[data-rid]").filter({ hasText: "H-2" }).first().click();
  await expect(page).toHaveURL(/requirement=/);
  await page.waitForLoadState("networkidle");
  const reads = pageReads(page);
  await page.getByRole("button", { name: "Send back", exact: true }).click();
  await page.getByRole("textbox", { name: /missing|Why|reason/i }).fill("Say how long the review takes.");
  await page.getByRole("button", { name: "Send back", exact: true }).last().click();
  await expect(page.getByText(/^Sent back by/).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(reads).toEqual([]);
});
