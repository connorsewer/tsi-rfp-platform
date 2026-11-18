import { expect, type Page } from "@playwright/test";
import { flow, pressUntil, SGI } from "./flow";

/** D-428: Draft and Review, walked with odd input. Runs after the expert link (expert-link.walk.ts), which needs answer 4.01 as the link sent it. Answer 4.01 is the fixture's one drafted answer, version 2, approved. */

async function answer(page: Page) {
  await page.goto(`/rfps/${SGI}/drafting`);
  await page.goto((await page.getByRole("link", { name: /^4\.01 / }).getAttribute("href"))!);
}

async function openEditor(page: Page) {
  await answer(page);
  const editor = page.getByRole("textbox", { name: "Answer text" });
  await pressUntil(
    () => page.getByRole("button", { name: "Edit answer" }).first().click({ timeout: 1_000 }),
    () => expect(editor).toBeVisible({ timeout: 2_000 }),
  );
  return editor;
}

async function newLine(page: Page, words: string, style?: RegExp) {
  // The far end of the last line, so the new line starts after every word already there.
  const last = page.getByRole("textbox", { name: "Answer text" }).locator("p").last();
  const box = (await last.boundingBox())!;
  await last.click({ position: { x: box.width - 1, y: box.height - 4 } });
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(words);
  if (style) {
    await page.getByRole("button", { name: /^Style: / }).click();
    await page.getByRole("menuitemradio", { name: style }).click();
  }
}

flow("Draft: a heading that starts with a lowercase letter, and 24/7 Support", "A heading on Draft is not marked when it starts with a lowercase letter, or \"24/7 Support\" is refused as a heading.", async (page) => {
  await openEditor(page);
  await newLine(page, "overview", /^Heading 1/);
  await expect(page.locator("[data-heading-problem]")).toHaveText("overview");
  await page.getByRole("button", { name: /^Save as version/ }).click();
  await expect(page.getByText("Fix the marked heading first.", { exact: true })).toBeVisible();
  // Changed as the line says, the mark goes; a heading that starts with a number is a heading as it is (D-425).
  await page.locator("[data-heading-problem]").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Delete");
  await page.keyboard.type("O");
  await newLine(page, "24/7 Support", /^Heading 2/);
  await expect(page.locator("[data-heading-problem]")).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
});

flow("Review: editing an approved answer", "Saving a change to an approved answer on Draft keeps it approved, or loses the version before it.", async (page) => {
  await openEditor(page);
  await newLine(page, "Walk check: one more sentence, with emoji ✅ and right-to-left words שלום עולם.");
  await page.getByRole("button", { name: /^Save as version/ }).click();
  await expect(page.getByRole("combobox", { name: "Show version" })).toContainText("Version 3", { timeout: 20_000 });
  // The new words are not approved, and version 2 is still there to read.
  await expect(page.getByText(/Approved by/)).toHaveCount(0);
  await page.getByRole("combobox", { name: "Show version" }).click();
  await expect(page.getByRole("option", { name: /Version 2/ })).toBeVisible();
});

flow("Draft: two tabs save the same answer", "When two tabs save the same answer on Draft, one change is lost without a message, or the page shows an error.", async (page) => {
  // A tab in the background gets no animation frames, so a press there never sees a stable button:
  // each tab is brought to the front before it is used, as a person would.
  const other = await page.context().newPage();
  await page.bringToFront();
  const a = await openEditor(page);
  await other.bringToFront();
  await openEditor(other);
  await page.bringToFront();
  await newLine(page, "Saved from the first tab.");
  await other.bringToFront();
  await newLine(other, "Saved from the second tab.");
  await page.bringToFront();
  await page.getByRole("button", { name: /^Save as version/ }).click();
  await expect(a).toBeHidden({ timeout: 20_000 });
  await other.bringToFront();
  await other.getByRole("button", { name: /^Save as version/ }).click();
  // The second save either lands as a newer version (its editor closes) or says why it did not; it never vanishes.
  const otherEditor = other.getByRole("textbox", { name: "Answer text" });
  const notice = other.getByText(/(saved|drafted) version \d+ on .+, while you were (editing|writing)\./);
  await expect.poll(async () => (await notice.count()) > 0 || !(await otherEditor.isVisible()), { timeout: 20_000 }).toBe(true);
  await page.bringToFront();
  await answer(page);
  const saved = page.getByText("Saved from the second tab.");
  // D-430: the tab says who saved first, by name, and keeps its own words in the editor.
  const told = notice;
  const kept = otherEditor.getByText("Saved from the second tab.");
  const toldAndKept = (await told.count()) > 0 && (await kept.count()) > 0;
  expect((await saved.count()) > 0 || toldAndKept, "the second tab's change was saved, or the tab said why and kept the words").toBe(true);
  if (toldAndKept) expect(await told.first().textContent(), "the notice names a person, not an account id").not.toMatch(/\b[a-z]+\.[a-z]+\b saved/);
  await other.close();
});

flow("Save during a restart", "A save made while Signet restarts is lost, or shows the error screen, instead of being sent again under the restarting line.", async (page) => {
  await openEditor(page);
  await newLine(page, "Saved while the site restarted.");
  // The first save meets the restart: the proxy's fast 502. The next one reaches the server (D-387).
  let posts = 0;
  await page.route("**/*", (route) => {
    const r = route.request();
    if (r.method() === "POST" && r.headers()["next-action"] && ++posts === 1) return route.fulfill({ status: 502, contentType: "text/html", body: "Application failed to respond" });
    return route.fallback();
  });
  await page.getByRole("button", { name: /^Save as version/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Signet is restarting. Your change is being sent again. Please wait." })).toBeVisible();
  await expect(page.getByText("Saved while the site restarted.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("textbox", { name: "Answer text" })).toBeHidden({ timeout: 30_000 });
  expect(posts).toBeGreaterThanOrEqual(2);
});
