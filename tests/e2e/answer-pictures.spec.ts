import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { SGI } from "./every-page";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * D-459. Pictures in the answer editor. One picture pasted alone becomes one of the RFP's exhibits and
 * goes in after the paragraph, with "Added to Exhibits." and Undo, which takes it out of the editor and
 * off the RFP. A paste of words and pictures from Word brings the words, and a line that stays says how
 * many pictures did not come in until Picture is pressed. Nothing is saved here: each test cancels. The
 * upload and Undo are acts, so these run as the second super admin (second-person.ts).
 */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==";
const WORD_HTML = `<html><body><p class="MsoNormal">Barb's words about the team.</p><p><img src="file:///C:/Users/barb/clip_image001.png" width="200"></p><p>More words.</p><p><img src="file:///C:/Users/barb/clip_image002.png"></p></body></html>`;

async function openEditor(page: Page) {
  await page.goto(`/rfps/${SGI}/drafting`);
  await page.goto((await page.getByRole("link", { name: /^4\.01 / }).getAttribute("href"))!);
  const editor = page.getByRole("textbox", { name: "Answer text" });
  await expect(async () => {
    if (!(await editor.isVisible())) await page.getByRole("button", { name: "Edit answer" }).first().click({ timeout: 1_000 });
    await expect(editor).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await editor.locator("p").first().click();
  return editor;
}

/** A paste into the editor, as the browser hands it over: a picture file, or Word's HTML. */
async function paste(page: Page, what: { png?: string; html?: string }) {
  await page.getByRole("textbox", { name: "Answer text" }).evaluate((el, w) => {
    const data = new DataTransfer();
    if (w.png) data.items.add(new File([Uint8Array.from(atob(w.png), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
    if (w.html) {
      data.setData("text/html", w.html);
      data.setData("text/plain", "Barb's words about the team.\n\nMore words.");
    }
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, what);
}

test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ storageState: JOANNA });

test.describe("pictures in the answer editor", () => {
  let db: Database.Database;
  test.beforeAll(() => {
    db = new Database(E2E.db);
  });
  test.afterAll(() => db.close());

  test("one pasted picture is added to Exhibits and goes in; Undo takes it out and off the RFP", async ({ page }) => {
    const editor = await openEditor(page);
    await paste(page, { png: PNG });
    await expect(page.getByText("Added to Exhibits.")).toBeVisible();
    const block = editor.locator("[data-figure]");
    await expect(block).toHaveCount(1);
    await expect(block).toContainText("Picture · Pasted picture.png");
    const id = (await block.getAttribute("data-figure"))!;
    expect(db.prepare("select taken_off_at from rfp_exhibits where exhibit_id = ?").get(id)).toEqual({ taken_off_at: null });

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(block).toHaveCount(0);
    await expect.poll(() => (db.prepare("select taken_off_at from rfp_exhibits where exhibit_id = ?").get(id) as { taken_off_at: string | null }).taken_off_at).not.toBeNull();
    await page.getByRole("button", { name: "Cancel" }).first().click();
  });

  test("words and pictures pasted from Word bring the words, and a line says what did not come in until Picture", async ({ page }) => {
    await page.clock.install();
    const editor = await openEditor(page);
    await paste(page, { html: WORD_HTML });
    await expect(editor).toContainText("Barb's words about the team.");
    const line = page.getByRole("status").filter({ hasText: "2 pictures did not come in. Use Picture to add them." });
    await expect(line).toBeVisible();
    // It stays: no timeout takes it away, however long the page's clock runs.
    await page.clock.runFor(60_000);
    await expect(line).toBeVisible();

    await page.getByRole("button", { name: "Picture", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Put a picture in" })).toContainText("It goes after this paragraph.");
    await expect(line).toHaveCount(0);
    await page.getByRole("dialog", { name: "Put a picture in" }).getByRole("button", { name: "Cancel" }).click();
  });
});
