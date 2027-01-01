import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { paste } from "./answer-table";
import { open } from "./every-page";

/**
 * D-653: on the As in Word paper an answer opens in place, and its Formatting bar stays on top while a long
 * answer scrolls under it: no words show above the bar, and nothing pinned covers it. Nothing is saved.
 */
async function paper(page: Page) {
  await open(page, "/rfps");
  const href = await page.locator("#main a", { hasText: "Saskatchewan" }).first().getAttribute("href");
  await open(page, `/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/drafting/document`);
  await page.getByText("As in Word", { exact: true }).first().click();
}

for (const width of [1280, 400]) {
  test(`at ${width} px: the Formatting bar stays on top while the answer scrolls`, async ({ browser }) => {
    // The phone is a touch screen, where the pinned views row is taller.
    const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width, height: 800 }, hasTouch: width === 400, isMobile: width === 400 });
    const page = await context.newPage();
    await paper(page);
    await page.getByRole("button", { name: /^Edit / }).first().click();
    const form = page.locator('form[aria-label^="Edit"]');
    const bar = form.getByRole("toolbar", { name: "Formatting" });
    await expect(bar).toBeVisible();
    await form.getByRole("textbox").first().click();
    await bar.scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 500);
    // The form's own top has scrolled away, so the bar is held by sticky.
    await expect.poll(async () => (await form.boundingBox())!.y < (await bar.boundingBox())!.y - 100).toBe(true);
    const top = await bar.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      // Its top edge too: nothing pinned above covers any of it.
      const onTop = el.contains(document.elementFromPoint(x, box.top + box.height / 2)) && el.contains(document.elementFromPoint(x, box.top + 2));
      // Just above the bar is the page above the form, never the answer's words.
      const above = document.elementFromPoint(x, box.top - 2);
      return { onTop, wordsAbove: !!above && el.closest("form")!.contains(above) };
    });
    expect(top).toEqual({ onTop: true, wordsAbove: false });
    await expect(form.getByRole("button", { name: /^Style: / })).toBeInViewport();
    await context.close();
  });
}

test("words typed in an answer stay when the view switches, both ways", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await paper(page);
  await page.getByRole("button", { name: /^Edit / }).first().click();
  const box = page.locator('form[aria-label^="Edit"]').getByRole("textbox").first();
  await box.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("Typed before the switch. ");
  await page.getByText("Writing", { exact: true }).first().click();
  await expect(page.locator('form[aria-label^="Edit"]').getByRole("textbox").first()).toContainText("Typed before the switch.");
  await page.getByText("As in Word", { exact: true }).first().click();
  await expect(page.locator('form[aria-label^="Edit"]').getByRole("textbox").first()).toContainText("Typed before the switch.");
});

test("a table or heading put in from inside a list is in the text that Save stores", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await paper(page);
  const form = page.locator('form[aria-label^="Edit"]');
  const box = form.getByRole("textbox").first();
  await page.getByRole("button", { name: /^Edit / }).first().click();
  await box.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- First point");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second point");
  await paste(page, "<ul><li><p>Pasted point</p><table><tr><td>Pasted cell</td><td>One</td></tr><tr><td>Next</td><td>Two</td></tr></table></li></ul><h2>Pasted Heading</h2><h2>Next Heading</h2>");
  await box.getByText("First point").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await form.getByRole("button", { name: /^Table, two columns/ }).click();
  await page.keyboard.type("Typed cell");
  // The other view opens the same edit from the text a Save would store.
  await page.getByText("Writing", { exact: true }).first().click();
  await expect(form.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
  await expect(box.locator("td", { hasText: "Typed cell" })).toBeVisible();
  await expect(box.locator("td", { hasText: "Pasted cell" })).toBeVisible();
  await expect(box.locator("p[data-heading]", { hasText: "Next Heading" })).toBeVisible();
  await expect(box.locator("li", { hasText: "First point" })).toHaveText("First point");
});

test("in the dark theme the controls on the paper keep their light colours", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const colours = async () => {
    await paper(page);
    await page.getByRole("button", { name: /^Edit / }).first().click();
    const form = page.locator('form[aria-label^="Edit"]');
    await expect(form).toBeVisible();
    const of = (name: RegExp) => form.getByRole("button", { name }).first().evaluate((el) => `${getComputedStyle(el).color} on ${getComputedStyle(el).backgroundColor}`);
    return { style: await of(/^Style: /), cancel: await of(/^Cancel$/), save: await of(/^Save as version/) };
  };
  await page.emulateMedia({ colorScheme: "light" });
  const light = await colours();
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await colours()).toEqual(light);
});

test("Dark blue goes on selected words in its colour, and comes off again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await paper(page);
  await page.getByRole("button", { name: /^Edit / }).first().click();
  const form = page.locator('form[aria-label^="Edit"]');
  const box = form.getByRole("textbox").first();
  await box.click();
  await page.keyboard.press("ControlOrMeta+Home");
  const styleMenu = () => form.getByRole("button", { name: /^Style: / }).click();
  const darkBlue = page.getByRole("menuitemcheckbox", { name: "Dark blue" });
  // With nothing selected there is nothing to colour.
  await styleMenu();
  await expect(darkBlue).toBeDisabled();
  await page.keyboard.press("Escape");
  // The menu gives focus back to its button once it has closed; the keys go to the words after that.
  await expect(page.getByRole("menu")).toBeHidden();
  await box.click();
  await expect(box).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  await selectWords(box, 3);
  await styleMenu();
  await darkBlue.click();
  await expect(page.getByRole("menu")).toBeHidden();
  const blue = box.locator('span[data-run="dark-blue"]');
  await expect(blue).toHaveCount(1);
  // The paper stays light in the dark theme, so the words keep the Style Template's dark blue.
  expect(await blue.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(0, 30, 65)");
  await styleMenu();
  await expect(darkBlue).toHaveAttribute("aria-checked", "true");
  await darkBlue.click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(blue).toHaveCount(0);
});

test("takes a word style off only the selected words, and says to select words first", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await paper(page);
  await page.getByRole("button", { name: /^Edit / }).first().click();
  const form = page.locator('form[aria-label^="Edit"]');
  const box = form.getByRole("textbox").first();
  await box.click();
  await page.keyboard.press("ControlOrMeta+Home");
  const styleMenu = () => form.getByRole("button", { name: /^Style: / }).click();
  const darkBlue = page.getByRole("menuitemcheckbox", { name: "Dark blue" });
  await styleMenu();
  await expect(page.getByText("Selected words: select the words first")).toBeVisible();
  await page.keyboard.press("Escape");
  // The menu gives focus back to its button once it has closed; the keys go to the words after that.
  await expect(page.getByRole("menu")).toBeHidden();
  await box.click();
  await expect(box).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Home");
  await selectWords(box, "TSI uses a".length);
  await styleMenu();
  await darkBlue.click();
  await expect(page.getByRole("menu")).toBeHidden();
  const blue = box.locator('span[data-run="dark-blue"]');
  await expect(blue).toHaveText("TSI uses a");
  await selectWords(box, "TSI".length);
  await styleMenu();
  await darkBlue.click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(blue).toHaveCount(1);
  await expect(blue).toHaveText("uses a");
});

/** Selects the answer's first characters as the editor holds them, so the test waits on no key timing. */
async function selectWords(box: Locator, n: number) {
  await box.evaluate((el, n) => {
    const editor = (el as HTMLElement & { editor: { commands: { setTextSelection: (r: { from: number; to: number }) => void; focus: () => void } } }).editor;
    editor.commands.setTextSelection({ from: 1, to: 1 + n });
    editor.commands.focus();
  }, n);
}
