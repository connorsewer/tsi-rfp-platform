import { expect, test, type Page } from "@playwright/test";
import { open } from "./every-page";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * D-658: Draft opens on Needs you. seed-held.ts gives an RFP two answer changes and one best
 * guess, so Needs you has a focus card with a waiting block and other rows. Acts run as the second super admin.
 * SHOTS=<dir> saves the Needs you and All shots at 1280 and 400, light and dark.
 */
test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ storageState: JOANNA });

async function draft(page: Page, query = "") {
  await open(page, "/rfps");
  await page.getByRole("link", { name: /Held Undo Water District/ }).first().click();
  await page.waitForURL(/\/rfps\/[^/]+/);
  const rfp = new URL(page.url()).pathname.split("/")[2];
  await open(page, `/rfps/${rfp}/drafting/document${query}`);
  return rfp;
}
const filter = (page: Page) => page.getByRole("group", { name: "Show" });
const pressed = (page: Page, name: string) => expect(filter(page).getByRole("button", { name: new RegExp(`^${name},`) })).toHaveAttribute("aria-pressed", "true");
const press = (page: Page, name: string) => filter(page).getByRole("button", { name: new RegExp(`^${name},`) }).click();
const card = (page: Page) => page.getByRole("region", { name: /of \d+ that need you/ });
// The theme fades in; a shot taken mid-fade makes every act look disabled.
const settle = async (page: Page, scheme: "light" | "dark") => {
  await page.waitForFunction((want) => document.documentElement.dataset.theme === want, scheme);
  await page.waitForFunction(() => document.getAnimations().length === 0);
};
const count = async (page: Page, name: string) => Number(((await filter(page).getByRole("button", { name: new RegExp(`^${name},`) }).getAttribute("aria-label")) ?? "").replace(/\D+/g, ""));

for (const width of [1280, 400]) {
  test(`at ${width} px: Draft opens on Needs you with one open answer, one dark button, and counts that add up`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await draft(page);
    await pressed(page, "Needs you");
    await expect(card(page)).toHaveCount(1);
    const [needs, all, approved] = [await count(page, "Needs you"), await count(page, "All"), await count(page, "Approved")];
    expect(needs).toBeGreaterThan(0);
    expect(needs + approved).toBeLessThanOrEqual(all);
    // Exactly one dark (primary) button on the card.
    await expect(card(page).locator("button[data-variant=default], a[data-variant=default]")).toHaveCount(1);
    // No sideways scroll.
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth + 1)).toBe(true);
    if (process.env.SHOTS) {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await settle(page, scheme);
        await page.screenshot({ path: `${process.env.SHOTS}/draft-needs-you-${width}${scheme === "dark" ? "-dark" : ""}.png`, fullPage: true });
      }
      await page.emulateMedia({ colorScheme: "light" });
      await press(page, "All");
      await page.waitForURL(/show=all/);
      await settle(page, "light");
      await page.screenshot({ path: `${process.env.SHOTS}/draft-all-${width}.png`, fullPage: false });
    }
    void info;
  });
}

test("J and K walk Needs you, a row opens as the card, and a link to any answer opens it", async ({ page }) => {
  await draft(page);
  const first = await card(page).getAttribute("aria-label");
  await page.locator("body").press("j");
  await expect(card(page)).not.toHaveAttribute("aria-label", first!);
  await page.locator("body").press("k");
  await expect(card(page)).toHaveAttribute("aria-label", first!);
  const row = page.getByRole("list", { name: "Other answers that need you" }).getByRole("link").first();
  const label = (await row.innerText()).split("\n")[1] ?? "";
  await row.click();
  await expect(card(page)).toContainText(label.split(" ")[0]);
});

test("All shows the whole document, and Approved and Needs you switch back", async ({ page }) => {
  await draft(page, "?show=all");
  await pressed(page, "All");
  await expect(card(page)).toHaveCount(0);
  await press(page, "Needs you");
  await expect(card(page)).toHaveCount(1);
});

test("the keys line is hidden on a touch screen", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: JOANNA, hasTouch: true, isMobile: true, viewport: { width: 400, height: 900 } });
  const page = await ctx.newPage();
  await draft(page);
  await expect(page.getByText(/^Keys:/)).toBeHidden();
  // Skip is a 44 px target to a touch.
  const skip = await card(page).getByRole("link", { name: "Skip" }).boundingBox();
  expect(skip!.height).toBeGreaterThanOrEqual(44);
  expect(skip!.width).toBeGreaterThanOrEqual(44);
  await ctx.close();
});

const needsElectric = (page: Page) => seededRfp(page, /Needs You Electric/);
const longList = (page: Page) => seededRfp(page, /Long List Gas/);
async function seededRfp(page: Page, name: RegExp) {
  await open(page, "/rfps");
  await page.getByRole("link", { name }).first().click();
  await page.waitForURL(/\/rfps\/[^/]+/);
  const rfp = new URL(page.url()).pathname.split("/")[2];
  await open(page, `/rfps/${rfp}/drafting/document`);
  return rfp;
}

// One dark button on the card in every state. seed-held.ts gives Change waiting and Best guess; seed-needs.ts the other four.
test("the open answer has exactly one dark button in every Needs you state", async ({ page }) => {
  const seen: string[] = [];
  for (const go of [draft, needsElectric]) {
    await go(page);
    const rows = await page.getByRole("list", { name: "Other answers that need you" }).getByRole("link").count();
    for (let i = 0; i <= rows; i++) {
      const state = (await card(page).locator("p").first().innerText()).split("\n").join(" ");
      seen.push(state);
      if (process.env.SHOTS) await card(page).screenshot({ path: `${process.env.SHOTS}/draft-state-${seen.length}.png` });
      await expect(card(page).locator("[data-variant=default]"), state).toHaveCount(1);
      // The cost on the dark button reads in the button's own color.
      const cost = card(page).locator("[data-variant=default] span", { hasText: /^about \$/ });
      if (await cost.count()) expect(await cost.evaluate((e) => getComputedStyle(e).color === getComputedStyle(e.closest("button")!).color), state).toBe(true);
      // one Edit act on the card, whatever its words.
      await expect(card(page).getByRole("button", { name: /^(Edit|Fill the blank|Read again)/ }).filter({ visible: true }), state).toHaveCount(/Not drafted/.test(state) ? 0 : 1);
      if (i < rows) {
        const before = await card(page).getAttribute("aria-label");
        await page.locator("body").press("j");
        await expect(card(page)).not.toHaveAttribute("aria-label", before!);
      }
    }
  }
  for (const word of ["Change waiting", "Best guess", "To confirm", "Question changed", "To read", "Not drafted"]) expect(seen.join(" | ")).toContain(word);
});

// A is the approve path of the card's own button, in the same state. D-560: Approve never waits on the
// checks, so the button is Approve answer even on words they have not read, and the key help names A the same.
test("A on the open answer names the same approval as its button", async ({ page }) => {
  await needsElectric(page);
  await expect(card(page).getByRole("button", { name: /^Approve answer/ })).toBeVisible();
  await page.locator("body").press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  // Two keys name it, one action: ⌘↵ and A.
  await expect(help.getByText("Approve the answer")).toHaveCount(2);
  await expect(help.getByText("Next answer that needs you")).toBeVisible();
});

// While a change waits, its block holds the one Edit and the one Reject; Send back is in More.
test("a waiting change shows one Edit, and Send back only in More", async ({ page }) => {
  await draft(page);
  await expect(card(page).locator("p").first()).toContainText("Change waiting");
  await expect(card(page).getByRole("button", { name: /^Edit/ })).toHaveCount(1);
  await expect(card(page).getByRole("button", { name: "Send back" })).toHaveCount(0);
  await card(page).getByRole("button", { name: "More" }).filter({ visible: true }).click();
  await expect(page.getByRole("menuitem", { name: "Send back" })).toBeVisible();
});

// The card shows the new words, so approving the old ones from it would mislead.
test("while a change waits nothing on the card approves the old words", async ({ page }) => {
  await draft(page);
  await expect(card(page).locator("p").first()).toContainText("Change waiting");
  const before = await card(page).getAttribute("aria-label");
  await expect(card(page).getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  await page.locator("body").press("a");
  await page.locator("body").press("ControlOrMeta+Enter");
  await page.locator("body").press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" }).getByText("Approve the answer")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveAttribute("aria-label", before!);
  await expect(page.getByText(/^Approved H-/)).toHaveCount(0);
});

test("a row or J pressed far down the list brings the opened answer into view, with focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await longList(page);
  await page.getByRole("button", { name: /^Show \d+ more/ }).click();
  const rows = page.getByRole("list", { name: "Other answers that need you" }).getByRole("link");
  for (const go of [() => rows.last().click(), () => page.keyboard.press("k")]) {
    const before = await card(page).getAttribute("aria-label");
    await rows.last().scrollIntoViewIfNeeded();
    await expect(card(page)).not.toBeInViewport();
    await go();
    await expect(card(page)).not.toHaveAttribute("aria-label", before!);
    await expect(card(page)).toBeInViewport({ ratio: 1 });
    await expect(card(page)).toBeFocused();
  }
});

test("the open answer says how many comments are open, and the link shows them", async ({ page }) => {
  await needsElectric(page);
  for (const label of ["N-2", "N-3"]) {
    await card(page).getByRole("link", { name: "Skip" }).click();
    await expect(card(page).locator("p").first()).toContainText(label);
  }
  if (process.env.SHOTS) await card(page).screenshot({ path: `${process.env.SHOTS}/draft-card-comment.png` });
  await card(page).getByRole("link", { name: "1 open comment" }).click();
  await pressed(page, "All");
  await expect(page.getByText("Say which day of the month.").filter({ visible: true }).first()).toBeInViewport();
});

// The clean line and a long Needs you list, at 1280 and 400, light and dark.
test("a long list shows 15 rows, Show N more, and the clean line", async ({ page }) => {
  await longList(page);
  await expect(page.getByText("6 clean answers are ready.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Other answers that need you" }).getByRole("link")).toHaveCount(15);
  await expect(page.getByRole("button", { name: /^Show \d+ more/ })).toBeVisible();
  if (!process.env.SHOTS) return;
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 900 });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page, scheme);
      await page.screenshot({ path: `${process.env.SHOTS}/draft-long-${width}${scheme === "dark" ? "-dark" : ""}.png`, fullPage: true });
    }
    await page.getByRole("button", { name: /^Show \d+ more/ }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOTS}/draft-long-${width}-dark-end.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });
});

// A link to a place in the document must show that place, although the page opens on one answer.
test("a link to an answer in the document opens All beside that answer, from a saved address too", async ({ page }) => {
  const rfp = await draft(page, "?show=all");
  const id = await page.locator('[id^="q-"]').last().getAttribute("id");
  for (const at of [`?show=all#${id}`, `#${id}`]) {
    await page.goto("about:blank");
    await page.goto(`/rfps/${rfp}/drafting/document${at}`);
    await expect(page.locator(`[id="${id}"]`)).toBeInViewport();
    await pressed(page, "All");
  }
});

test("unsaved words in the open answer are asked about before anything closes them", async ({ page }) => {
  await needsElectric(page);
  const box = card(page).getByRole("textbox", { name: "Answer text" });
  await card(page).getByRole("button", { name: "Fill the blank" }).click();
  await box.click();
  await page.keyboard.type("Typed words. ");
  const ask = page.getByRole("alertdialog", { name: "Discard your changes to this answer?" });
  const leave = [
    () => card(page).getByRole("link", { name: "Skip" }).click(),
    () => press(page, "All"),
    () => page.getByText("As in Word", { exact: true }).first().click(),
  ];
  for (const go of leave) {
    await go();
    await ask.getByRole("button", { name: "Keep editing" }).click();
    await expect(ask).toBeHidden();
    await expect(box).toContainText("Typed words.");
  }
});

test("typed words in a waiting change and in a best guess are asked about too", async ({ page }) => {
  await draft(page);
  const guessAt = async () => {
    for (let i = 0; i < 3 && !(await card(page).getByRole("region", { name: "Best guess" }).count()); i++) {
      const before = await card(page).getAttribute("aria-label");
      await page.locator("body").press("j");
      await expect(card(page)).not.toHaveAttribute("aria-label", before!);
    }
    await card(page).getByRole("button", { name: "Edit the best guess" }).press("Enter");
  };
  const editors = [
    { start: () => card(page).getByRole("button", { name: "Edit", exact: true }).click(), ask: "Discard your changes to the proposed words?" },
    { start: guessAt, ask: "Discard your changes to the best guess?" },
  ];
  for (const { start, ask: said } of editors) {
    await start();
    const box = card(page).getByRole("textbox");
    await box.press("End");
    await box.pressSequentially("Typed words.");
    const ask = page.getByRole("alertdialog", { name: said });
    for (const go of [() => card(page).getByRole("link", { name: "Skip" }).click(), () => press(page, "All")]) {
      await go();
      await ask.getByRole("button", { name: "Keep editing" }).click();
      await expect(ask).toBeHidden();
      await expect(box).toHaveValue(/Typed words\./);
    }
    await card(page).getByRole("link", { name: "Skip" }).click();
    await ask.getByRole("button", { name: "Discard" }).click();
    await expect(card(page).getByRole("textbox")).toHaveCount(0);
  }
});

test("Skip on the last answer goes back to the first", async ({ page }) => {
  await needsElectric(page);
  const first = await card(page).getAttribute("aria-label");
  const total = await count(page, "Needs you");
  for (let i = 0; i < total; i++) {
    const before = await card(page).getAttribute("aria-label");
    await card(page).getByRole("link", { name: "Skip" }).click();
    await expect(card(page)).not.toHaveAttribute("aria-label", before!);
  }
  await expect(card(page)).toHaveAttribute("aria-label", first!);
});

// The page opened with no answer named in its address, and by the time it updates another answer is the first.
test("the open answer and its typed words stay when it stops being the first that needs a person", async ({ page, context }) => {
  await longList(page);
  const open = card(page).locator("p").first();
  const label = (await open.innerText()).match(/L-\d+/)![0];
  await card(page).getByRole("button", { name: "Edit answer" }).click();
  const box = page.getByRole("textbox", { name: "Answer text" });
  await box.click();
  await page.keyboard.type("Typed words. ");

  const colleague = await context.newPage();
  await longList(colleague);
  const needs = await count(colleague, "Needs you");
  await expect(card(colleague)).toContainText(label);
  await colleague.locator("body").press("a");
  await expect(card(colleague)).not.toContainText(label);
  // Approve moves on to the next answer, and the keyboard goes with it.
  await expect(card(colleague)).toBeFocused();
  await expect(async () => {
    await longList(colleague);
    await expect(card(colleague)).not.toContainText(label, { timeout: 1_000 });
  }).toPass();
  await colleague.close();

  // Coming back to the tab reads the page again.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => count(page, "Needs you")).toBe(needs - 1);
  await expect(box).toContainText("Typed words.");
  await expect(page.getByRole("region", { name: new RegExp(label) })).toBeVisible();
});
