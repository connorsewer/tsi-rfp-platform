import { expect, test } from "@playwright/test";

/**
 * D-534. Library › Facts's keeping pickers change the fact in place and leave the row's drawer shut: a choice in a
 * select's list is a click in a portal that React sends up to the row, and the row must not take it as "open me".
 * The test puts the owner back, so the fixture reads as it did for the specs after it.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("choosing an expert in the row sets it and does not open the fact", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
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
