import { expect, test, type Page } from "@playwright/test";
import { settle } from "./every-page";

/**
 * D-637. A writer makes a section on Library › Facts, moves facts into it from its menu, and each step has Undo.
 * Removing the section leaves every fact under Other facts. The test ends with no section, so the fixture reads as it did.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const SECTION = "Headcount";
const FACT = "Company headcount";

const registry = (page: Page) => page.getByRole("table", { name: "Facts registry" });
const heading = (page: Page) => registry(page).getByRole("columnheader", { name: new RegExp(`^${SECTION}`) });

test("a section is made, filled from its menu, and removed, each with Undo, and no fact is deleted", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  await settle(page);
  const facts = await registry(page).getByRole("row").filter({ hasText: FACT }).count();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New section…" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill(SECTION);
  await page.getByRole("button", { name: "Add section" }).click();
  await expect(heading(page)).toBeVisible();
  await expect(registry(page).getByText("No facts yet.")).toBeVisible();
  // The next New section starts empty, not on the last name.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New section…" }).click();
  await expect(page.getByRole("dialog").getByLabel("Name")).toHaveValue("");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `Section ${SECTION}: more` }).click();
  await page.getByRole("menuitem", { name: "Move facts here" }).click();
  const dialog = page.getByRole("dialog", { name: `Move facts to ${SECTION}` });
  // The find starts on the section's name, so the facts named for it are the ones listed.
  await expect(dialog.getByRole("textbox", { name: "Find a fact" })).toHaveValue(SECTION);
  await dialog.getByRole("listitem").filter({ hasText: FACT }).getByRole("checkbox").click();
  await dialog.getByRole("button", { name: "Move 1 fact" }).click();

  const moved = page.locator("[data-sonner-toast]").filter({ hasText: `Moved “${FACT}” to ${SECTION}.` });
  await expect(moved).toBeVisible();
  await expect(heading(page)).toContainText("· 1");
  await moved.getByRole("button", { name: "Undo" }).click();
  await expect(registry(page).getByText("No facts yet.")).toBeVisible();

  await page.getByRole("button", { name: `Section ${SECTION}: more` }).click();
  await page.getByRole("menuitem", { name: "Remove section" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: `Removed ${SECTION}.` })).toBeVisible();
  await expect(heading(page)).toHaveCount(0);
  await expect(registry(page).getByRole("row").filter({ hasText: FACT })).toHaveCount(facts);
});
