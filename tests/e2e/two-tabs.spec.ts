import Database from "better-sqlite3";
import crypto from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { SGI } from "./every-page";

/**
 * D-430. The same answer open in two tabs: the first tab's save lands, and the second tab's save is refused. The
 * second tab keeps its typed words and says who saved which version, by name; Cancel asks before it drops them.
 * Coming back to a tab during an edit shows the same notice before Save is pressed. The first tab's save is made
 * here as a row, under Nikki's id, so no check is queued; every row made here goes at the end.
 */
const TYPED = "Words typed in the second tab.";
const THEIRS = "Words Nikki saved in the first tab.";

function latest(db: Database.Database) {
  // 4.01 is the fixture's one drafted answer on this RFP.
  const q = db.prepare("select requirement_id from requirements where rfp_id = ? and source_label = '4.01'").get(SGI) as { requirement_id: string };
  return db.prepare("select * from response_items where requirement_id = ? order by version desc limit 1").get(q.requirement_id) as Record<string, unknown> & { version: number; response_item_id: string };
}

function insert(db: Database.Database, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  db.prepare(`insert into response_items (${cols.map((c) => `"${c}"`).join(", ")}) values (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c] as string | number | null));
}

/** Another tab's save of the next version, as Nikki. */
function savedElsewhere(db: Database.Database, text: string) {
  const row = { ...latest(db) };
  row.response_item_id = crypto.randomUUID();
  row.version = (row.version as number) + 1;
  row.response_text = text;
  row.edited_by = "nikki.parker";
  row.edited_at = new Date().toISOString();
  row.created_at = row.edited_at;
  row.status = "drafted";
  insert(db, row);
  return row as { response_item_id: string; version: number };
}

async function openEditor(page: Page) {
  await page.goto(`/rfps/${SGI}/drafting`);
  await page.goto((await page.getByRole("link", { name: /^4\.01 / }).getAttribute("href"))!);
  const editor = page.getByRole("textbox", { name: "Answer text" });
  await expect(async () => {
    if (!(await editor.isVisible())) await page.getByRole("button", { name: "Edit answer" }).first().click({ timeout: 1_000 });
    await expect(editor).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return editor;
}

async function type(page: Page, words: string) {
  await page.getByRole("textbox", { name: "Answer text" }).locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(words);
}

test.describe("the same answer saved in two tabs", () => {
  let db: Database.Database;
  const made: string[] = [];
  test.beforeAll(() => {
    db = new Database(E2E.db);
  });
  test.afterAll(() => {
    for (const id of made) db.prepare("delete from response_items where response_item_id = ?").run(id);
    db.close();
  });

  test("the second tab keeps its words, names who saved first, and Cancel asks before showing their version", async ({ page }) => {
    await openEditor(page);
    const opened = latest(db).version;
    await type(page, TYPED);
    const theirs = savedElsewhere(db, THEIRS);
    made.push(theirs.response_item_id);

    await page.getByRole("button", { name: `Save as version ${opened + 1}` }).click();
    const notice = page.locator("[data-saved-first]");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("role", "status");
    await expect(notice).toContainText(`Nikki Parker saved version ${theirs.version} on `);
    await expect(notice).toContainText(`Your words below are not saved yet. Version ${theirs.version + 1} will hold your words only. Version ${theirs.version} stays in the history.`);
    await expect(page.getByText("nikki.parker")).toHaveCount(0);
    // The page catches up to their version around the editor.
    await expect(page.getByText(new RegExp(`^Version ${theirs.version} · `)).first()).toBeVisible();
    // The editor is still open with the typed words, and Save now names the next version.
    await expect(page.getByRole("textbox", { name: "Answer text" })).toContainText(TYPED);
    await expect(page.getByRole("button", { name: `Save as version ${theirs.version + 1}` })).toBeVisible();

    // What their version changed, closed until asked for; removed words struck, added words underlined.
    const show = notice.getByRole("button", { name: `Show what changed in version ${theirs.version}` });
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await show.click();
    await expect(notice.locator("ins").filter({ hasText: "Nikki" })).toBeVisible();
    await expect(notice.locator("ins").first()).toHaveCSS("text-decoration-line", "underline");
    await expect(notice.locator("del").first()).toHaveCSS("text-decoration-line", "line-through");

    // Cancel asks first; Discard shows their version.
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText(`Discard your words and show version ${theirs.version}?`)).toBeVisible();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Answer text" })).toHaveCount(0);
    await expect(page.getByText(THEIRS)).toBeVisible();
  });

  test("coming back to the tab during an edit shows the notice before Save is pressed", async ({ page }) => {
    await openEditor(page);
    await type(page, TYPED);
    const theirs = savedElsewhere(db, `${THEIRS} Again.`);
    made.push(theirs.response_item_id);
    // The tab goes to the back and comes to the front again.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("[data-saved-first]")).toContainText(`Nikki Parker saved version ${theirs.version} on `);
    await expect(page.getByRole("textbox", { name: "Answer text" })).toContainText(TYPED);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Answer text" })).toHaveCount(0);
  });

  test("the tab's return reads nothing while a save is being sent again after a restart", async ({ page }) => {
    await openEditor(page);
    await page.clock.install();
    await type(page, TYPED);
    const theirs = savedElsewhere(db, `${THEIRS} Third.`);
    made.push(theirs.response_item_id);
    // The first send meets the restart gap (a fast 502); the second reaches the server.
    let posts = 0;
    let reads = 0;
    await page.route("**/rfps/**", (route) => {
      const r = route.request();
      if (r.method() === "POST" && r.headers()["next-action"]) {
        posts++;
        if (posts === 1) return route.fulfill({ status: 502, body: "Application failed to respond" });
      } else if (r.headers()["rsc"]) reads++;
      return route.fallback();
    });
    await page.getByRole("button", { name: /^Save as version/ }).click();
    await expect.poll(() => posts).toBe(1);
    const before = reads;
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(reads).toBe(before);
    await page.clock.fastForward(2_500);
    await expect(page.locator("[data-saved-first]")).toHaveCount(1);
    await expect(page.locator("[data-saved-first]")).toContainText(`saved version ${theirs.version}`);
    expect(posts).toBe(2);
    // After the refusal the page reads once to show the newer version (and prefetches its links); it never sends again.
    await expect(page.getByText(/^Saved /)).toHaveCount(0);
    await page.clock.fastForward(30_000);
    expect(posts).toBe(2);
    await page.unroute("**/rfps/**");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
  });

  test("on Draft › Document, the inline edit keeps its words and names who saved first", async ({ page }) => {
    await page.goto(`/rfps/${SGI}/drafting/document?show=all`);
    const form = page.getByRole("form", { name: /^Edit 4\.01/ });
    // D-522: Edit sits on the row, or in More when the row's mark has its own act (the tests above leave Nikki's newer version).
    const more = page.getByRole("button", { name: /^More for 4\.01/ });
    const inline = page.locator("[data-row]").filter({ has: more }).getByRole("button", { name: "Edit", exact: true });
    await expect(async () => {
      if (await inline.count()) await inline.click({ timeout: 1_000 });
      else {
        await more.click({ timeout: 1_000 });
        await page.getByRole("menuitem", { name: "Edit", exact: true }).click({ timeout: 1_000 });
      }
      await expect(form).toBeVisible({ timeout: 2_000 });
    }).toPass();
    await form.getByRole("textbox").locator("p").last().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type(TYPED);
    const theirs = savedElsewhere(db, `${THEIRS} Document.`);
    made.push(theirs.response_item_id);
    await form.getByRole("button", { name: /^Save as version/ }).click();
    await expect(form.locator("[data-saved-first]")).toContainText(`Nikki Parker saved version ${theirs.version} on `);
    await expect(form.getByRole("textbox")).toContainText(TYPED);
    await expect(form.getByRole("button", { name: `Save as version ${theirs.version + 1}` })).toBeVisible();
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText(`Discard your words and show version ${theirs.version}?`)).toBeVisible();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(form).toHaveCount(0);
  });

  test("writing an answer where the drafter wrote version 1 meanwhile keeps the words", async ({ page }) => {
    const q = db.prepare("select requirement_id from requirements where rfp_id = ? and source_label = '4.02'").get(SGI) as { requirement_id: string };
    await page.goto(`/rfps/${SGI}/drafting?requirement=${q.requirement_id}`);
    await expect(async () => {
      await page.getByRole("button", { name: "Write it yourself" }).first().click({ timeout: 1_000 });
      await expect(page.getByRole("form", { name: "Your answer" })).toBeVisible({ timeout: 2_000 });
    }).toPass();
    const form = page.getByRole("form", { name: "Your answer" });
    await form.getByRole("textbox").click();
    await page.keyboard.type(TYPED);
    const drafted = { ...latest(db), response_item_id: crypto.randomUUID(), requirement_id: q.requirement_id, version: 1, response_text: "Words the drafter wrote.", edited_by: null, status: "drafted" };
    insert(db, drafted);
    made.push(drafted.response_item_id);
    await form.getByRole("button", { name: "Save as version 1" }).click();
    await expect(form.locator("[data-saved-first]")).toContainText("Signet drafted version 1 on ");
    await expect(form.locator("[data-saved-first]")).toContainText("while you were writing.");
    await expect(form.getByRole("textbox")).toContainText(TYPED);
    await expect(form.getByRole("button", { name: "Save as version 2" })).toBeVisible();
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText("Discard your words and show version 1?")).toBeVisible();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByText("Words the drafter wrote.")).toBeVisible();
  });
});
