import { expect, test } from "@playwright/test";
import { settle } from "./every-page";

/**
 * D-534. Library › Facts's keeping pickers change the fact in place and leave the row's drawer shut: a choice in a
 * select's list is a click in a portal that React sends up to the row, and the row must not take it as "open me".
 * The test puts the owner back, so the fixture reads as it did for the specs after it. Each test waits for the table to
 * measure its columns first: until then a full-width row counts a dropped column, and the cells move under the pointer.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("choosing an expert in the row sets it and does not open the fact", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  await settle(page);
  const registry = page.getByRole("table", { name: "Facts registry" });
  const picker = registry.getByRole("combobox", { name: "Expert on Clearlake acquisitions" });

  await picker.click();
  const first = page.getByRole("option").nth(1);
  const name = (await first.innerText()).trim();
  await first.click();
  await expect(picker).toContainText(name);
  expect(new URL(page.url()).searchParams.get("ev"), "the fact's drawer stays shut").toBeNull();

  await picker.click();
  await page.getByRole("option", { name: "No expert" }).click();
  await expect(picker).toContainText("Not set");
  expect(new URL(page.url()).searchParams.get("ev")).toBeNull();
});

test("a day picked as Last checked waits, and Undo records nothing", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  await settle(page);
  const registry = page.getByRole("table", { name: "Facts registry" });
  const picker = registry.getByRole("button", { name: /^Last checked, Clearlake acquisitions:/ });
  const before = await picker.getAttribute("aria-label");

  await picker.click();
  await page.getByRole("textbox", { name: "Last checked, Clearlake acquisitions, type a day" }).fill("2026-03-02");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveAttribute("aria-label", /March 2, 2026|Mar 2, 2026/);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Checked Clearlake acquisitions on Mar 2, 2026." });
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Undone. Nothing was recorded.")).toBeVisible();
  await expect(picker).toHaveAttribute("aria-label", before!);
  await page.reload({ waitUntil: "load" });
  await expect(picker).toHaveAttribute("aria-label", before!);
});

test("L-34: the Expert column hides when every fact holds one value, and Undo brings it back", async ({ page }) => {
  // The fixture's Company revenue is the only fact with an expert, so the experts differ and the column is drawn.
  await page.goto("/content/facts", { waitUntil: "load" });
  await settle(page);
  const registry = page.getByRole("table", { name: "Facts registry" });
  const column = registry.getByRole("columnheader", { name: "Expert" });
  const picker = registry.getByRole("combobox", { name: "Expert on Company revenue" });
  await expect(column).toBeVisible();
  const name = (await picker.innerText()).trim();

  // Clear that one expert through the row's picker: now no fact has one, so the column goes and the line says it once.
  await picker.click();
  await page.getByRole("option", { name: "No expert" }).click();
  await expect(column).toHaveCount(0);
  await expect(registry.locator('[data-slot="table-norms"]')).toContainText("No fact has an expert yet.");

  // Undo sets the expert back: the facts differ again, so the column and its picker return.
  await page.locator("[data-sonner-toast]").last().getByRole("button", { name: "Undo" }).click();
  await expect(column).toBeVisible();
  await expect(picker).toContainText(name);
  await expect(registry.locator('[data-slot="table-norms"]')).not.toContainText("expert");
  await page.reload({ waitUntil: "load" });
  await expect(picker).toContainText(name);
});
