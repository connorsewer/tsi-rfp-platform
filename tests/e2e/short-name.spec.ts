import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * D-659. The client's short name on Draft › Proposal's Cover saves when the person leaves the field, by the D-563
 * rules: once, only when the words changed, and never through the page's own Save.
 */
test.describe("the short name on the Cover", () => {
  let db: Database.Database;
  let rfpId: string;
  let before: string | null;
  const stored = () => (db.prepare("select client_short_name n from rfp_opportunities where rfp_id = ?").get(rfpId) as { n: string | null }).n;
  const saves = () => (db.prepare("select count(*) n from workflow_events where rfp_id = ? and event_type = 'rfp.details_edited'").get(rfpId) as { n: number }).n;
  const field = (page: Page) => page.getByRole("textbox", { name: "Short name" });
  const open = async (page: Page) => {
    await page.goto(`/rfps/${rfpId}/drafting/proposal`);
    await page.waitForLoadState("networkidle");
  };

  test.beforeAll(() => {
    db = new Database(E2E.db);
    rfpId = (db.prepare("select rfp_id id from rfp_opportunities where lifecycle_state = 'drafting' order by rfp_name limit 1").get() as { id: string }).id;
    before = stored();
  });
  test.beforeEach(() => void db.prepare("update rfp_opportunities set client_short_name = null where rfp_id = ?").run(rfpId));
  test.afterAll(() => {
    db.prepare("update rfp_opportunities set client_short_name = ? where rfp_id = ?").run(before, rfpId);
    db.close();
  });

  test("Enter then leaving saves once, Undo takes it back, and leaving it unchanged or after Escape saves nothing", async ({ page }) => {
    await open(page);
    const start = saves();
    await field(page).fill("the City");
    await field(page).press("Enter");
    await field(page).press("Tab");
    await expect(page.getByText("Short name saved. The proposal says “the City” after the full name.")).toHaveCount(1);
    expect(stored()).toBe("the City");
    expect(saves()).toBe(start + 1);
    await expect(page).toHaveURL(/\/drafting\/proposal$/);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(field(page)).toHaveValue("");
    expect(stored()).toBeNull();
    const undone = saves();

    await field(page).fill("the Town");
    await field(page).press("Escape");
    await expect(field(page)).toHaveValue("");
    await field(page).press("Tab");
    // A save that did start would land before this one, so the count tells.
    await field(page).fill("QLX");
    await field(page).press("Tab");
    await expect.poll(stored).toBe("QLX");
    expect(saves()).toBe(undone + 1);
  });

  test("a refusal shows under the field and keeps the words; emptying the field removes the name", async ({ page }) => {
    db.prepare("update rfp_opportunities set client_short_name = 'QLX' where rfp_id = ?").run(rfpId);
    await open(page);
    const long = "the Regional Transportation Authority of the North";
    await field(page).fill(long);
    await field(page).press("Tab");
    await expect(field(page)).toHaveAccessibleDescription(/Keep the short name to 40 characters/);
    await expect(field(page)).toHaveAttribute("aria-invalid", "true");
    await expect(field(page)).toHaveValue(long);
    expect(stored()).toBe("QLX");

    await field(page).fill("");
    await field(page).press("Tab");
    await expect(page.getByText("Short name removed")).toBeVisible();
    expect(stored()).toBeNull();
  });

  test("a save that fails and then lands with the same words takes its error away", async ({ page }) => {
    await open(page);
    await page.route("**/drafting/proposal", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, body: "" }) : route.continue()));
    await field(page).fill("the City");
    await field(page).press("Tab");
    await expect(field(page)).toHaveAccessibleDescription(/That did not save/);
    expect(stored()).toBeNull();

    await page.unrouteAll();
    await field(page).focus();
    await field(page).press("Tab");
    await expect.poll(stored).toBe("the City");
    await expect(field(page)).not.toHaveAccessibleDescription(/That did not save/);
    await expect(field(page)).not.toHaveAttribute("aria-invalid", "true");
  });

  test("leaving the page with the cursor in the field saves the words", async ({ page }) => {
    await open(page);
    await page.goto(`/rfps/${rfpId}/drafting`);
    await page.waitForLoadState("networkidle");
    await page.locator('a[href$="/drafting/proposal"]').first().click();
    await expect(field(page)).toBeVisible();
    await field(page).fill("the City");
    // Back moves no focus, so only the field's own guard can save.
    await page.goBack();
    await expect(page).toHaveURL(/\/drafting(\?.*)?$/);
    await expect.poll(stored).toBe("the City");
  });
});
