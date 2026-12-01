import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { findBreaks } from "./overflow";

/**
 * Parsing step 3 (D-196): Requirements beside the RFP's own pages, on Nikki's FAU ITN
 * (seed-passages.ts). The page is drawn in the browser by pdf.js under the enforced script policy;
 * a row turns the page to its words, the words select their row, a narrow pane shows the words
 * cropped from the page, and a list is confirmed once every kind is settled. Nothing calls a model.
 */

const refused: string[] = [];
test.beforeEach(async ({ page }) => {
  await page.exposeFunction("e2eRefused", (what: string) => refused.push(what));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { e2eRefused(w: string): void }).e2eRefused(`${e.violatedDirective} ${e.blockedURI} on ${location.pathname}`)));
});
test.afterEach(() => expect(refused.splice(0), "the script policy refused something").toEqual([]));

let url = "";
async function requirements(page: Page, query = "") {
  if (!url) {
    await page.goto("/rfps");
    const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
    url = `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/requirements`;
  }
  await page.goto(url + query);
  await expect(page.getByRole("list", { name: "Requirements by file" })).toBeVisible();
  // The server draws the list before React takes it over; a row pressed before then opens nothing. React takes a long
  // list over in slices and draws the result in one go at the end, which can move the row under a press already begun,
  // so wait for a row's own handlers and then for the browser to go idle, which it does only once React has finished.
  await page.waitForFunction(() => {
    // A view with no rows (a filter that matches none) has only the page around them to wait for.
    const row = document.querySelector("#main tbody tr[data-row]") ?? document.querySelector("#main");
    return !!row && Object.keys(row).some((k) => k.startsWith("__reactProps$") || k.startsWith("__reactFiber$"));
  });
  await page.evaluate(() => new Promise((done) => requestIdleCallback(() => done(null), { timeout: 5000 })));
}

test("a row turns the page to its words, and the words select their row", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const pane = page.getByRole("complementary", { name: "The RFP's pages" });
  await expect(pane).toBeVisible();
  // D-286: a list squeezed beside the pages stays a table; phone rows are for a phone's screen.
  await expect(page.getByRole("table", { name: "Requirements" }).locator("thead")).toBeVisible();

  await page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" }).click();
  const pageBox = pane.getByRole("textbox", { name: "Page, 1 to 14" });
  await expect(pageBox).toHaveValue("4");
  // The row's passage is drawn on the page and outlined.
  await expect(pane.locator("[data-passage].outline-activity")).toHaveCount(1);

  // D-367: a page number typed in the box, then Enter, turns to that page; past the last page goes to the last.
  await pageBox.fill("9");
  await pageBox.press("Enter");
  await expect(pane.getByRole("group", { name: /, page 9$/ })).toBeVisible();
  await pageBox.fill("99");
  await pageBox.press("Enter");
  await expect(pageBox).toHaveValue("14");
  await expect(pane.getByRole("group", { name: /, page 14$/ })).toBeVisible();
  // Selecting the row again turns back to its words.
  await page.locator("tbody tr", { hasText: "TAXES: FAU is a public body" }).click();
  await page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" }).click();
  await expect(pageBox).toHaveValue("4");

  // Pressing another passage selects its row; each passage in a row is a button named for it.
  await pane.getByRole("button", { name: /^3: instruction, TAXES/ }).click();
  await expect(page.locator("tbody tr[data-selected]", { hasText: "TAXES: FAU is a public body" })).toBeVisible();
});

for (const pane of [
  { name: "Ask docked", viewport: { width: 1280, height: 900 }, ask: true },
  { name: "phone", viewport: { width: 390, height: 844 }, ask: false },
]) {
  test(`the open row shows its words on the page, and fits: ${pane.name}`, async ({ browser }) => {
    const context = await browser.newContext({ storageState: E2E.storageState, viewport: pane.viewport, reducedMotion: "reduce" });
    await context.addCookies([
      { name: "tsi_ev_width", value: "560", url: E2E.baseURL },
      { name: "tsi_rail", value: "expanded", url: E2E.baseURL },
    ]);
    const page = await context.newPage();
    // Ask opens docked from its address. ⌘J pressed again until the page took it could land twice on a slow
    // runner and shut Ask again (#763).
    await requirements(page, pane.ask ? "?ask=new" : "");
    if (pane.ask) await expect(page.getByRole("button", { name: "Close Ask" }), "Ask is docked").toBeVisible();
    await expect(page.getByRole("complementary", { name: "The RFP's pages" })).toBeHidden();
    const row = page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" });
    if (pane.ask) {
      // Scrolling to the row folds the RFP header, and beside a docked Ask its two-line name folds to one, so the
      // row moves. A person scrolls, then presses; the test does the same rather than press while it moves.
      // When the row already shows, scrolling it into view moves nothing, so the pane is wheeled until the header folds.
      await row.scrollIntoViewIfNeeded();
      await expect(async () => {
        if (await page.locator("[data-condensed]").count()) return;
        await row.hover();
        await page.mouse.wheel(0, 120);
        await expect(page.locator("[data-condensed]")).toHaveCount(1, { timeout: 1_000 });
      }).toPass();
      await row.scrollIntoViewIfNeeded();
    }
    await row.click();
    const crop = page.getByRole("group", { name: /^4 on FAU 2027-ITN-0008-AK\.pdf, page 4$/ });
    await crop.scrollIntoViewIfNeeded();
    await expect(crop.locator("[data-passage]")).toHaveCount(1);
    expect(await findBreaks(page)).toEqual([]);

    // The whole page opens in the Evidence tab, turned to the row's words.
    await page.getByRole("button", { name: "See the whole page" }).click();
    const evidence = page.getByRole("complementary", { name: "Evidence" });
    await expect(evidence.getByRole("textbox", { name: "Page, 1 to 14" })).toHaveValue("4");
    await expect(evidence.locator("[data-passage].outline-activity")).toHaveCount(1);
    expect(await findBreaks(page)).toEqual([]);
    await context.close();
  });
}

test("the RFP header opens again when the list is back at the top, while the page beside it stays turned to the open row", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  // Row 16's words sit low on page 4, so opening it scrolls the page beside the list by code (D-331).
  await page.locator("tbody tr", { hasText: "AS SPECIFIED: All materials" }).click();
  await expect(page.getByRole("region", { name: "16 detail", exact: true })).toBeVisible();
  const list = page.getByRole("table", { name: "Requirements" });
  const scrollList = (top: number) => list.evaluate((t, to) => {
    let n: HTMLElement | null = t as HTMLElement;
    while (n && n.scrollHeight <= n.clientHeight) n = n.parentElement;
    n!.scrollTop = to;
  }, top);
  await scrollList(400);
  await expect(page.locator("[data-condensed]")).toHaveCount(1);
  await scrollList(0);
  await expect(page.locator("[data-condensed]")).toHaveCount(0);
});

test("the page beside turning itself late does not fold the RFP header", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The file comes slowly, as on a busy server, so the page beside turns to the row's words after the list is back at the top.
  await page.route(/\/requirements\/file\//, async (route) => {
    await new Promise((done) => setTimeout(done, 2_500));
    await route.continue();
  });
  await requirements(page);
  await page.locator("tbody tr", { hasText: "AS SPECIFIED: All materials" }).click();
  const list = page.getByRole("table", { name: "Requirements" });
  const scrollList = (top: number) => list.evaluate((t, to) => {
    let n: HTMLElement | null = t as HTMLElement;
    while (n && n.scrollHeight <= n.clientHeight) n = n.parentElement;
    n!.scrollTop = to;
  }, top);
  await scrollList(400);
  await expect(page.locator("[data-condensed]")).toHaveCount(1);
  await scrollList(0);
  await expect(page.locator("[data-condensed]")).toHaveCount(0);
  // The page turns to row 16's words by code; the header stays open.
  const turned = () =>
    page.locator('[aria-label="FAU 2027-ITN-0008-AK.pdf, page 4"]').evaluate((el) => {
      let n: HTMLElement | null = el as HTMLElement;
      while (n && n.scrollHeight <= n.clientHeight) n = n.parentElement;
      return n?.scrollTop ?? 0;
    });
  let last = -1;
  await expect.poll(async () => {
    const now = await turned();
    const still = now > 32 && now === last;
    last = now;
    return still;
  }, { timeout: 15_000, intervals: [300] }).toBe(true);
  await expect(page.locator("[data-condensed]")).toHaveCount(0);
});

test("a list is confirmed once every kind is settled, under the person's name", async ({ page }) => {
  // Ten rows settled one by one, each a server round trip: about 30 s here, near the 60 s default on a busy CI runner.
  await page.setViewportSize({ width: 1440, height: 900 });
  // D-521 step 3: drafting no longer waits for the list, before or after it is confirmed.
  await requirements(page);
  const drafting = url.replace(/requirements$/, "drafting");
  await page.goto(drafting);
  await expect(page.getByRole("button", { name: "Draft this answer" }).first()).toBeVisible();
  await expect(page.getByText("Drafting waits on the requirements list.")).toHaveCount(0);

  await page.goto(url);
  // The confirm is live from the start; pressed early, it says what comes first.
  const confirm = page.getByRole("button", { name: /^Confirm \d+ rows$/ });
  await confirm.click();
  await expect(page.getByText("the types of 10 rows still need confirming")).toBeVisible();
  // A press that lands before the page wakes does nothing, so press until the filter takes (the button then reads "Show every row").
  // A press that took but answers slowly has already turned the button, so press only while it still reads "10 to confirm type".
  const filter = page.getByRole("button", { name: "10 to confirm type" });
  await expect(async () => {
    if (await filter.isVisible()) await filter.click({ timeout: 1_000 });
    await expect(page.getByRole("button", { name: "Show every row" })).toBeVisible({ timeout: 2_000 });
  }).toPass();
  for (let left = 10; left > 0; left--) {
    const row = page.locator("tbody tr").first();
    const no = (await row.getByRole("checkbox").getAttribute("aria-label"))!.replace(/^Select /, "");
    await row.click();
    // The detail names the row just pressed before its type is chosen, so a detail left on the last row fails here, not on a timeout.
    const detail = page.getByRole("region", { name: `${no} detail`, exact: true });
    await expect(detail).toBeVisible();
    await detail.getByRole("group", { name: "Choose the type" }).getByRole("button").first().click();
    await expect(page.getByText(left > 1 ? `Confirm the ${left - 1} type` : "Check the rows against the RFP's pages, then confirm.")).toBeVisible();
  }
  await page.goto(url);
  await expect(page.getByText(/^Records as /)).toBeVisible();
  await confirm.click();
  await expect(page.getByText(/^Confirmed by .+ · /)).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await page.goto(drafting);
  await expect(page.getByRole("button", { name: "Draft this answer" }).first()).toBeVisible();
});

test("a long passage in Correct this question keeps Save in view, on a laptop and a phone", async ({ page }) => {
  for (const size of [{ width: 1280, height: 720 }, { width: 400, height: 700 }]) {
    await page.setViewportSize(size);
    await requirements(page);
    await page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "What the RFP asks" }).fill("CONTRACTOR represents and warrants that it is not excluded. ".repeat(60));
    // The dialog stays inside the window and its body scrolls; the footer stays put.
    const box = (await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    await expect(dialog.getByRole("button", { name: "Save question" })).toBeInViewport({ ratio: 1 });
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
});

test("with rows picked, Edit says it changes the open row only and points to Mark as", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const open = page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" });
  await open.click();
  // Pick the two rows under the open one, which is on screen: rows at the top of the list can sit under the list's sticky
  // head once the page turns to the open row, and a press there lands on the head (CI, 16 Nov).
  for (const n of [1, 2]) await open.locator(`xpath=following-sibling::tr[${n}]`).getByRole("checkbox").check();
  await expect(page.getByRole("toolbar", { name: "Change the selected requirements" }).getByRole("button", { name: "Mark as" })).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/^Save updates only this (question|heading|instruction|lead-in|row)\. To change the 2 rows you selected in the list, close this and use Mark as on the bar above the list\.$/)).toBeVisible();
  // Under Type too, since that is the field a person goes to.
  await expect(dialog.getByText("This row only. To change Type on the 2 selected rows, use Mark as.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

// D-309, Nikki on UCLA: a gate recorded Not a gate says who took it off, with no disposition form, and can be made a gate again.
test("a gate recorded Not a gate shows who took it off, not the gate form, and can be made a gate again", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  await page.locator("tbody tr", { hasText: "TAXES: FAU is a public body" }).click();
  // D-584: Make a gate asks which group answers it; Signet's suggestion is first.
  await page.getByRole("button", { name: "Make a gate", exact: true }).click();
  await page.getByRole("menuitem").first().click();
  const record = page.getByRole("button", { name: "Record gate decision" });
  await expect(record).toBeVisible();
  await page.getByRole("radio", { name: "Not a gate" }).check();
  await page.getByRole("textbox", { name: /^(Rationale|Why this differs from the suggestion)/ }).fill("Joined into the row above.");
  await record.click();

  // "Not a gate. Removed as a gate by <name>, <date and time>." and the reason under it.
  await expect(page.locator("p", { hasText: /^Not a gate\. Removed as a gate by .+, .+\.\u201cJoined into the row above\.\u201d$/ })).toBeVisible();
  await expect(record).toBeHidden();
  // The pane's acts carry no second Make a gate: the line under Not a gate is the one way back.
  await expect(page.getByRole("button", { name: "Make a gate", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Make it a gate again" }).click();
  await expect(page.getByText(/is a gate again, waiting on a decision\./)).toBeVisible();
  await expect(record).toBeVisible();

  // Back as it was: no gate on the row. The pane redraws with "Gate made by …" first; on CI's runner the sticky
  // bar and that line were still over Remove as a gate when a pointer press came, so it is pressed from the keyboard.
  await expect(page.locator("p", { hasText: /^Gate made by / })).toBeVisible();
  const remove = page.getByRole("button", { name: "Remove as a gate" });
  await remove.focus();
  await page.keyboard.press("Enter");
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Remove as a gate" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByRole("button", { name: "Make a gate", exact: true })).toBeVisible();
});

// D-584 day-one test: Make a gate asks the group; the group chosen is the one the row, the pane and a later category change keep.
test("Make a gate asks which group answers it, and the group chosen stays when the category changes (D-584)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const row = page.locator("tbody tr", { hasText: "TAXES: FAU is a public body" });
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await row.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Gates for 1" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("Make a gate. Which group answers it?")).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toContainText("Signet suggests");
  await menu.getByRole("menuitem", { name: /^Finance/ }).click();
  await expect(page.getByText(/^Made 1 gate, group Finance\.$/)).toBeVisible();
  await expect(row.getByText("Finance", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(row.getByText("Not sent", { exact: true }).filter({ visible: true })).toBeVisible();

  // A category change moves only Signet's suggestion, never a group a person chose.
  await row.getByRole("checkbox").check();
  await bar.getByRole("button", { name: /^Mark as/ }).click();
  await page.getByRole("menuitem", { name: /^Category/ }).click();
  await page.getByRole("menuitem", { name: "Security" }).click();
  await expect(row.getByText("Finance", { exact: true }).filter({ visible: true })).toBeVisible();
  // The category goes back, so the other tests find the row as it was. The Undo is the category toast's, not the gate's.
  await page.locator("[data-sonner-toast]").filter({ hasText: /Security/ }).getByRole("button", { name: "Undo" }).click();
  await expect(row.getByText("Finance", { exact: true }).filter({ visible: true })).toBeVisible();

  // Picked again, the menu says it is a gate already and offers Change group.
  await row.getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Gates for 1" }).click();
  await expect(page.getByRole("menu").getByText("Already a gate")).toBeVisible();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Change group" })).toBeVisible();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Clear" }).click();

  // The row's pane says who chose it.
  await row.getByText("TAXES: FAU is a public body").click();
  await expect(page.getByText(/^Chosen by .+, [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();

  // Leave the list as the other tests expect it: the gate comes off and the category goes back.
  await page.getByRole("button", { name: "Remove as a gate" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove as a gate" }).click();
  await expect(row.getByText("Not sent", { exact: true }).filter({ visible: true })).toHaveCount(0);
});

// D-578: Mark as sets the category on many rows at once, with Undo.
test("Mark as › Category sets the category on the selected rows, and Undo puts it back (D-578)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await page.locator("tbody tr", { hasText: "TAXES: FAU is a public body" }).getByRole("checkbox").check();
  await page.locator("tbody tr", { hasText: "MISTAKES: Proposers" }).getByRole("checkbox").check();
  await bar.getByRole("button", { name: "Mark as" }).click();
  await page.getByRole("menuitem", { name: "Category" }).click();
  await page.getByRole("menuitem", { name: "Insurance", exact: true }).click();
  await expect(page.getByText(/^Set 2 rows to Insurance\./)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/back as they were\./)).toBeVisible();
});

// D-282, Nikki's painter: passages picked on the RFP's page pick their rows in the list, for the bar.
test("Shift on a row's box in the list selects every row between, and Shift again clears the run", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const boxes = page.locator("tbody tr").getByRole("checkbox");
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await boxes.nth(1).click();
  await boxes.nth(5).click({ modifiers: ["Shift"] });
  await expect(bar.getByText("5 selected")).toBeVisible();
  for (const i of [1, 2, 3, 4, 5]) await expect(boxes.nth(i)).toBeChecked();
  await expect(boxes.nth(6)).not.toBeChecked();
  // From the last box pressed, a Shift press on a selected row takes the run back out.
  await boxes.nth(3).click({ modifiers: ["Shift"] });
  await expect(bar.getByText("2 selected")).toBeVisible();
  await expect(boxes.nth(3)).not.toBeChecked();
});

test("picking passages on the page picks their rows in the list", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const pane = page.getByRole("complementary", { name: "The RFP's pages" });
  await page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" }).click();
  await page.keyboard.press("Escape");
  await expect(pane.getByRole("textbox", { name: "Page, 1 to 14" })).toHaveValue("4");
  await expect(pane.getByText("Drag a box over passages, Ctrl-click one, or Shift-click to select a run. Selected rows show in the list.")).toBeVisible();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  const row = (words: string) => page.locator("tbody tr", { hasText: words });

  // Ctrl-click picks one row and leaves the open row as it was.
  await pane.getByRole("button", { name: /^3: instruction, TAXES/ }).click({ modifiers: ["ControlOrMeta"] });
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(row("TAXES: FAU is a public body").getByRole("checkbox")).toBeChecked();
  await expect(pane.getByRole("button", { name: /^Remove from selection: 3: instruction, TAXES/ })).toBeVisible();

  // Shift-click picks the run in list order from there.
  const passages = pane.locator("button[data-passage]");
  const names = await passages.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const taxes = names.findIndex((n) => /^3: instruction, TAXES/.test(n));
  await passages.nth(taxes + 2).click({ modifiers: ["Shift"] });
  await expect(bar.getByText("3 selected")).toBeVisible();

  // The badge takes one back out.
  await pane.getByRole("button", { name: /^Remove from selection: 3: instruction, TAXES/ }).click();
  await expect(bar.getByText("2 selected")).toBeVisible();
  await expect(row("TAXES: FAU is a public body").getByRole("checkbox")).not.toBeChecked();

  // A box dragged from the margin picks every row it touches; Clear empties the bar.
  await bar.getByRole("button", { name: "Clear" }).click();
  // From the page's left margin beside the first passage, which a run of the whole suite can leave scrolled to the pane's top edge.
  await passages.first().scrollIntoViewIfNeeded();
  const canvas = (await pane.locator("canvas").first().boundingBox())!;
  const first = (await passages.first().boundingBox())!;
  await page.mouse.move(canvas.x + 4, first.y + 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 4, first.y + first.height + 2, { steps: 4 });
  await page.mouse.up();
  await expect(bar.getByText(/^\d+ selected/)).toBeVisible();
});

// Selecting rows hides the hint over the page, and the pane grows. A page that then just fits must
// not turn the pane's scroll bar on and off, each turn drawing the page again at the other width, which flickers until the
// selection is cleared. The pane is set to that height here, from what it measures, and the page must hold still.
test("a page that just fits the pane holds still while rows are selected", async ({ playwright }) => {
  // Headless Chromium hides scroll bars; a Windows desk shows ones that take width, so this browser does too.
  const browser = await playwright.chromium.launch({ executablePath: process.env.PW_CHROMIUM, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const context = await browser.newContext({ storageState: E2E.storageState, baseURL: E2E.baseURL, reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await requirements(page);
    const pane = page.getByRole("complementary", { name: "The RFP's pages" });
    await page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" }).click();
    await page.keyboard.press("Escape");
    await expect(pane.getByRole("textbox", { name: "Page, 1 to 14" })).toHaveValue("4");
    await page.locator("tbody tr").getByRole("checkbox").nth(1).check();
    await expect(page.getByRole("toolbar", { name: "Change the selected requirements" }).getByText("1 selected")).toBeVisible();
    await expect(pane.getByText(/^Drag a box over passages/)).toBeHidden();
    const canvas = pane.locator("canvas");
    await expect(canvas).toBeVisible();

    // At this height the page runs past the pane, so its scroll bar shows and says how wide it is.
    const at = await pane.locator("div.overflow-auto").evaluate((el: HTMLElement, c) => {
      const pad = 24;
      const drawn = c as HTMLCanvasElement;
      return { bar: el.offsetWidth - el.clientWidth, inner: el.clientHeight, full: el.offsetWidth - pad, ratio: drawn.offsetHeight / drawn.offsetWidth, pad };
    }, await canvas.elementHandle());
    expect(at.bar, "the browser draws a scroll bar that takes width").toBeGreaterThan(0);
    // Halfway between the page's height drawn at the full width (needs the bar) and at the width left beside a bar (fits without it).
    const fits = at.ratio * at.full + at.pad - (at.ratio * at.bar) / 2;
    // The pane need not grow one for one with the window, so the window is moved until the pane sits in the band where only
    // the bar decides whether the page fits.
    const scroller = pane.locator("div.overflow-auto");
    const low = at.ratio * (at.full - at.bar) + at.pad;
    const high = at.ratio * at.full + at.pad;
    let height = 900;
    let inner = at.inner;
    for (let tries = 0; tries < 6 && !(inner > low && inner < high); tries++) {
      height = Math.round(height + fits - inner);
      await page.setViewportSize({ width: 1440, height });
      await expect.poll(() => scroller.evaluate((el) => el.clientHeight)).not.toBe(inner);
      inner = await scroller.evaluate((el) => el.clientHeight);
    }
    expect(inner).toBeGreaterThan(low);
    expect(inner).toBeLessThan(high);

    const frames = (n: number) => page.evaluate((count) => new Promise<void>((done) => {
      const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : done());
      step(count);
    }), n);
    await frames(20);
    await canvas.evaluate((el) => {
      const w = window as unknown as { e2eRedraws: number };
      w.e2eRedraws = 0;
      new MutationObserver((m) => (w.e2eRedraws += m.length)).observe(el, { attributes: true, attributeFilter: ["width", "height"] });
    });
    await frames(60);
    expect(await page.evaluate(() => (window as unknown as { e2eRedraws: number }).e2eRedraws), "the page is drawn again and again").toBe(0);
  } finally {
    await browser.close();
  }
});

// D-283, D-384: the ITN, read and listed before any of this, says so on Files from what that read wrote. Item 4 S1: each added
// file shows a role a person presses to change. Signet's guess from the name shows, and a file with none says Signet sets it after
// reading. Nothing is required before Add.
test("Files says what Signet did, and each added file shows Signet's role to change", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  await page.goto(url.replace(/\/requirements$/, "/package"));
  const files = page.getByRole("table", { name: "Package files" });
  await expect(files.locator("tr", { hasText: "FAU 2027-ITN-0008-AK.pdf" }).getByRole("cell", { name: "Read and listed" })).toBeVisible();

  await page.getByRole("button", { name: /Add files/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles([
    { name: "Business Associate Agreement.txt", mimeType: "text/plain", buffer: Buffer.from("Business associate agreement.") },
    { name: "Notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes.") },
  ]);
  await expect(dialog.getByText("Press a role to change it.")).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "What is Business Associate Agreement.txt? Change it" })).toHaveText(/Signet's guess: Contract or terms to review/);
  await expect(dialog.getByRole("combobox", { name: "What is Notes.txt? Change it" })).toHaveText(/Signet sets this after reading/);
  await expect(dialog.getByText("Choose what each file is.")).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "What is Notes.txt? Change it" }).click();
  await expect(page.getByRole("option", { name: "Signet sets this after reading" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("option", { name: "Past bid" })).toBeVisible();
  await expect(page.getByRole("option", { name: /^Keep without reading/ })).toContainText("Never read, so Ask and drafting never see it.");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

// D-393: a row whose words a person changed says so, the Words filter finds it, and its detail shows the words before.
test("a row whose words a person changed says Words changed, with who, when and the words before", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const row = page.locator("tbody tr", { hasText: "MISTAKES: Proposers are expected" });
  await expect(row.getByText("Words changed")).toHaveCount(0);
  await row.click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const words = dialog.getByRole("textbox", { name: "What the RFP asks" });
  const before = await words.inputValue();
  await words.fill(`${before} Read every page.`);
  await dialog.getByRole("button", { name: /^Save / }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByText("Words changed", { exact: true })).toBeVisible();

  const line = page.getByText(/^Words changed by .+, \w{3} \d{1,2}, /);
  await expect(line).toBeVisible();
  await line.click();
  await expect(page.getByText("Before", { exact: true })).toBeVisible();
  await expect(page.locator("ins", { hasText: "Read every page." })).toBeVisible();

  await page.getByRole("button", { name: "Words", exact: true }).click();
  await page.getByRole("menu", { name: "Words" }).getByText("Changed by a person", { exact: true }).click();
  await expect(page).toHaveURL(/words=changed/);
  await expect(page.locator("tbody tr")).toHaveCount(1);
});

test("Join rows makes picked rows next to each other one, and Undo on its toast takes it back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const rows = page.locator("tbody tr");
  const count = await rows.count();
  const boxes = rows.getByRole("checkbox");
  await boxes.nth(1).check();
  await boxes.nth(2).check();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await bar.getByRole("button", { name: "More for 2" }).click();
  await page.getByRole("menuitem", { name: "Join rows" }).click();
  await expect(page.getByText(/^2 rows joined into /)).toBeVisible();
  await expect(rows).toHaveCount(count - 1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(count);
});

test("More for N joins the rows picked at the press, not when the menu first opened (D-535)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const rows = page.locator("tbody tr");
  const count = await rows.count();
  const boxes = rows.getByRole("checkbox");
  for (const n of [1, 2, 3]) await boxes.nth(n).check();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await bar.getByRole("button", { name: "More for 3" }).click();
  await page.keyboard.press("Escape");
  await boxes.nth(3).uncheck();
  await bar.getByRole("button", { name: "More for 2" }).click();
  await page.getByRole("menuitem", { name: "Join rows" }).click();
  await expect(page.getByText(/^2 rows joined into /)).toBeVisible();
  await expect(rows).toHaveCount(count - 1);
  // The pick clears after a join, so the bar's acts go. Undo leaves the list as the other tests expect it.
  await expect(bar.getByRole("button", { name: /^More for/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(count);
});

for (const width of [1024, 1280]) {
  test(`the selection bar shows every act at ${width} with none scrolled out of sight (D-535)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await requirements(page);
    // The widest case: every row picked, so every kind of row is in the pick and every act shows.
    await page.getByRole("checkbox", { name: /^Select all \d+ requirements shown$/ }).first().check();
    const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
    for (const name of [/^Writer for/, /^Goes in for/, /^Expert for/, /^Gates for \d+/, /^More for/, "Mark as"]) await expect(bar.getByRole("button", { name })).toBeVisible();
    const acts = bar.locator(":scope > span").last();
    // Nothing scrolls out of sight: a bar too narrow for every act wraps to a second line instead.
    expect(await acts.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test("Move… says what moves before the press, puts picked rows at the end of a heading's section, and Undo on its toast puts them back (D-313, D-582)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const rows = page.locator("tbody tr");
  const before = await rows.allInnerTexts();
  await rows.getByRole("checkbox").nth(1).check();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await bar.getByRole("button", { name: "More for 1" }).click();
  await page.getByRole("menuitem", { name: "Move…" }).click();
  const dialog = page.getByRole("dialog", { name: /^Move / });
  await expect(dialog.getByRole("button", { name: "Under the heading", pressed: true })).toBeVisible();
  await dialog.getByRole("listbox", { name: "Headings" }).getByRole("option").last().click();
  await expect(dialog.getByText(/^Move .+ under .+\./)).toBeVisible();
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText(/[Mm]oved .*under /)).toBeVisible();
  await expect.poll(() => rows.allInnerTexts()).not.toEqual(before);
  await expect(rows).toHaveCount(before.length);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => rows.allInnerTexts()).toEqual(before);
});

test("on a phone the list is rows, and picking starts from More or a long press, with the bar at the foot (D-286)", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await requirements(page);
  const table = page.getByRole("table", { name: "Requirements" });
  await expect(table.locator("thead")).toBeHidden();
  const rows = table.locator("tbody tr[data-row]");
  // No boxes until picking starts.
  await expect(rows.first().getByRole("checkbox")).toBeHidden();

  await page.getByRole("button", { name: "More", exact: true }).last().click();
  await page.getByRole("menuitem", { name: "Select rows" }).click();
  const bar = page.getByRole("toolbar", { name: "Change the selected requirements" });
  await expect(bar).toContainText("Tap rows to select them");
  // While picking, a tap picks and opens nothing.
  await rows.nth(1).tap();
  await rows.nth(2).tap();
  await expect(bar).toContainText("2 selected");
  await expect(page).not.toHaveURL(/req=/);
  const box = (await bar.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 - 2);
  // D-535: on touch, More for N is a bottom sheet, never a submenu inside a menu.
  await bar.getByRole("button", { name: "More for 2" }).click();
  const sheet = page.getByRole("dialog", { name: "More for 2" });
  await expect(sheet.getByRole("button", { name: "Join rows" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Move…" })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  await bar.getByRole("button", { name: "Clear" }).click();
  await expect(bar).toBeHidden();

  // A finger held on a row picks it; its lift presses nothing under it.
  const at = (await rows.nth(3).boundingBox())!;
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x + 120, y: at.y + 16 }] });
  await expect(bar).toContainText("1 selected");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(bar).toContainText("1 selected");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await bar.getByRole("button", { name: "Clear" }).click();

  // Not picking, a tap opens the row.
  await rows.nth(4).tap();
  await expect(page).toHaveURL(/req=/);
  await context.close();
});

test("on a phone a filter opens as a bottom sheet, and the open row is a sheet with a handle and Previous and Next (D-287)", async ({ browser }) => {
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await requirements(page);

  // A tap on the chip raises its choices from the foot of the screen; a tap on one picks it and closes the sheet.
  await page.getByRole("button", { name: /^Type/ }).tap();
  const sheet = page.getByRole("dialog", { name: "Type" });
  await expect(sheet).toBeVisible();
  const box = (await sheet.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 - 2);
  const choice = sheet.getByRole("radio").nth(1);
  const words = (await choice.textContent())!.trim();
  expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await choice.tap();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: new RegExp(`^Type ?: ${words}$`) })).toBeVisible();
  // The first choice clears it.
  await page.getByRole("button", { name: /^Type/ }).tap();
  await expect(sheet.getByRole("radio", { name: words })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("radio").first().tap();
  await expect(page.getByRole("button", { name: "Type", exact: true })).toBeVisible();

  // The open row's sheet steps with Previous and Next, as J and K do on a desktop.
  const rows = page.getByRole("table", { name: "Requirements" }).locator("tbody tr[data-row]");
  await rows.nth(1).tap();
  const dock = page.locator("[data-dock]");
  await expect(dock).toBeVisible();
  await expect(dock).toContainText(/\b2 of \d+/);
  // The acts wrap inside the sheet, each a 44 px press.
  const remove = dock.getByRole("button", { name: "Remove", exact: true });
  const r = (await remove.boundingBox())!;
  expect(r.x + r.width).toBeLessThanOrEqual(390);
  expect(r.height).toBeGreaterThanOrEqual(44);
  const first = new URL(page.url()).searchParams.get("req");
  await dock.getByRole("button", { name: "Next requirement" }).tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("req")).not.toBe(first);
  await page.locator("[data-dock]").getByRole("button", { name: "Previous requirement" }).tap();
  await expect.poll(() => new URL(page.url()).searchParams.get("req")).toBe(first);

  // The handle takes it to full height, under the top bar; a drag down takes it back, and another closes it.
  await page.locator("[data-dock]").getByRole("button", { name: "Full height" }).tap();
  await expect(page.locator("[data-dock][data-full]")).toBeVisible();
  await expect.poll(async () => (await page.locator("[data-dock]").boundingBox())!.y).toBeLessThan(60);
  const cdp = await context.newCDPSession(page);
  const swipe = async () => {
    const at = (await page.locator("[data-dock] h2").boundingBox())!;
    const x = at.x + 4;
    let y = at.y + at.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 0; i < 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: (y += 20) }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await swipe();
  await expect(page.locator("[data-dock][data-full]")).toHaveCount(0);
  await expect(page.locator("[data-dock]")).toBeVisible();
  await swipe();
  await expect(page.locator("[data-dock]")).toHaveCount(0);
  await expect(page).not.toHaveURL(/req=/);
  await context.close();
});

// D-342, Nikki on Oakland #120: a writer leaves a question's words out of the response on its sheet; the list says
// "Answer only", and the toast's Undo puts the words back.
test("a question's words are left out of the response from its sheet, and Undo puts them back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await requirements(page);
  const row = page.locator("tbody tr", { hasText: "AS SPECIFIED: All materials and services proposed" });
  await row.click();
  await expect(page.getByText("The question's words and its label are included above the answer.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "In the response: Question and answer. Change it" }).click();
  // Both choices read the same; the one that stands carries the check.
  await expect(page.getByRole("menuitemradio", { name: "Include the question's words", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Do not include the question's words" }).click();
  await expect(page.getByText("The question's words are left out of the response. Only the answer is included.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "In the response: Answer only. Change it" })).toBeVisible();
  await expect(page.locator("p", { hasText: /^Set by .+\. Only the answer is included\. The question's words stay here for the writers\.$|^Set by .+\. Only the answer is included, under / })).toBeVisible();
  await expect(row.getByText(/^Answer only/)).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "In the response: Question and answer. Change it" })).toBeVisible();
  await expect(row.getByText(/^Answer only/)).toHaveCount(0);
});

// D-400: beside the RFP's pages the toolbar ran past its edge and cut "More · 2 not checked". With nothing left to give,
// the bar takes two rows instead; every control stays whole and inside it.
test("the Gates toolbar keeps every control whole and inside its edge, at 1180, 1280 and 1440", async ({ page }) => {
  for (const width of [1180, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await requirements(page, "?filter=gates");
    const find = page.getByRole("searchbox", { name: "Find a requirement" });
    await expect(find).toBeVisible();
    // The bar measures itself and may take two rows a frame later, so the check waits for it to settle.
    await expect(async () => {
      const out = await find.evaluate((el) => {
        const bar = el.closest<HTMLElement>("[class*='@container/bar']")!;
        const edge = bar.getBoundingClientRect();
        return [...bar.querySelectorAll<HTMLElement>("button, label, [role=combobox]")]
          .filter((c) => c.getClientRects().length > 0)
          .filter((c) => {
            const r = c.getBoundingClientRect();
            return r.left < edge.left - 1 || r.right > edge.right + 1 || c.scrollWidth > c.clientWidth + 1;
          })
          .map((c) => (c.getAttribute("aria-label") ?? c.textContent ?? "").trim());
      });
      expect(out, `at ${width}`).toEqual([]);
    }).toPass();
    await expect(page.locator("[data-fit]").getByRole("button", { name: /^More/ })).toBeInViewport({ ratio: 1 });
  }
});
