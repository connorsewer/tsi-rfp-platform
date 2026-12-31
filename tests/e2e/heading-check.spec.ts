import { expect, test, type Page } from "@playwright/test";
import { SGI } from "./every-page";

/**
 * D-425. A heading that would come back as words is marked where it is set, with the line that says
 * which word to change, and Save refuses it while the other edits stay. A heading whose first word has a
 * capital in it ("myTSI") is no problem. Nothing is saved: the edit is discarded at the end, so no check
 * runs and the fixture keeps its words.
 */
const LINE = 'A heading must start with a capital letter: change "overview" to "Overview".';

async function openEditor(page: Page) {
  // 4.01 is the fixture's one drafted answer on this RFP.
  await page.goto(`/rfps/${SGI}/drafting`);
  await page.goto((await page.getByRole("link", { name: /^4\.01 / }).getAttribute("href"))!);
  const editor = page.getByRole("textbox", { name: "Answer text" });
  // A press that lands before the page wakes does nothing, so press until the editor opens.
  await expect(async () => {
    if (!(await editor.isVisible())) await page.getByRole("button", { name: "Edit answer" }).first().click({ timeout: 1_000 });
    await expect(editor).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return editor;
}

async function newHeading(page: Page, words: string) {
  // A new line after the last paragraph: the end of the answer, then Enter. A click in the middle of the last line
  // can land on a flagged claim, whose popover takes the keys, so the caret goes to the end from the editor itself.
  const editor = page.getByRole("textbox", { name: "Answer text" });
  await editor.focus();
  await editor.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(words);
  await page.getByRole("button", { name: /^Style: / }).click();
  await page.getByRole("menuitemradio", { name: /^Heading 1/ }).click();
}

test("a heading that starts small is marked and refused, with the edits kept; myTSI is a heading", async ({ page }) => {
  await openEditor(page);
  await newHeading(page, "overview");
  const marked = page.locator("[data-heading-problem]");
  await expect(marked).toHaveText("overview");
  await expect(page.getByText(LINE, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: /^Save as version/ }).click();
  await expect(page.getByText("Fix the marked heading first.", { exact: true })).toBeVisible();
  // The words stay in the editor, still marked.
  await expect(marked).toHaveText("overview");

  // Changed as the line says, the mark and the line go.
  await marked.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await page.keyboard.type("O");
  await expect(page.locator("[data-heading-problem]")).toHaveCount(0);
  await expect(page.getByText(LINE, { exact: true })).toHaveCount(0);

  // A first word with a capital in it is a heading as it is.
  await newHeading(page, "myTSI — Client Reporting Portal");
  await expect(page.locator("p[data-heading='1']", { hasText: "myTSI — Client Reporting Portal" })).toBeVisible();
  await expect(page.locator("[data-heading-problem]")).toHaveCount(0);

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Answer text" })).toHaveCount(0);
});

test("Backspace before a heading or a Lead line under a list joins its words to the last list line, and Undo brings it back", async ({ page }) => {
  const editor = await openEditor(page);
  const under = editor.locator("p[data-heading='2'], p[data-style='lead']").last();
  await editor.focus();
  await editor.press("ControlOrMeta+End");
  for (const [words, style, nested, key] of [
    ["Alpha", "ControlOrMeta+Alt+2", false, "Backspace"],
    ["Bravo", "ControlOrMeta+Alt+4", false, "Backspace"],
    ["Charlie", "ControlOrMeta+Alt+2", true, "Backspace"],
    ["Delta", "ControlOrMeta+Alt+2", false, "ControlOrMeta+Backspace"],
  ] as const) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(`- ${words} one`);
    await page.keyboard.press("Enter");
    if (nested) await page.keyboard.press("Tab");
    await page.keyboard.type(`${words} two`);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    if (nested) await page.keyboard.press("Enter");
    await page.keyboard.type(`${words} head`);
    await page.keyboard.press(style);
    await expect(under).toHaveText(`${words} head`);
    await page.keyboard.press("Home");
    await page.keyboard.press(key);
    const joined = editor.locator("li p", { hasText: `${words} two` });
    await expect(joined).toHaveText(`${words} two${words} head`);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(under).toHaveText(`${words} head`);
    await expect(joined).toHaveText(`${words} two`);
    // The cursor stays where the words met, so the next letters go there.
    await page.keyboard.press(key);
    await page.keyboard.type(": ");
    await expect(joined).toHaveText(`${words} two: ${words} head`);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    if (nested) await page.keyboard.press("Enter");
  }
});
