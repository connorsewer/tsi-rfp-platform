import { expect, test } from "@playwright/test";
import { settle } from "./every-page";

/**
 * D-539. Delete fact in a fact's panel: the fact goes at once, the panel closes, and Undo on the toast puts it back.
 * Certifications never goes: its panel says why. The test ends with the fact back, so the fixture reads as it did.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const FACT = "Partner / attorney network";

test("a fact deleted from its panel leaves the table, and Undo puts it back", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  // Clicks wait for the table to measure its columns: until then a full-width row (the Certifications sets) counts a dropped one.
  await settle(page);
  const registry = page.getByRole("table", { name: "Facts registry" });
  await registry.getByRole("row").filter({ hasText: FACT }).first().click();
  await page.getByRole("button", { name: "Delete fact" }).click();

  const toast = page.locator("[data-sonner-toast]").filter({ hasText: `Deleted ${FACT}.` });
  await expect(toast).toBeVisible();
  expect(new URL(page.url()).searchParams.get("ev"), "the panel of a fact that is gone closes").toBeNull();
  await expect(registry.getByRole("row").filter({ hasText: FACT })).toHaveCount(0);

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: `${FACT} is back.` })).toBeVisible();
  await expect(registry.getByRole("row").filter({ hasText: FACT }).first()).toBeVisible();
});

test("Certifications cannot be deleted, and its panel says why", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  await settle(page);
  // The fact's own row, not the group heading of the same name.
  const registry = page.getByRole("table", { name: "Facts registry" });
  await registry.getByRole("row").filter({ has: page.getByRole("rowheader", { name: /^Certifications/ }) }).first().click();
  await expect(page.getByRole("button", { name: "Confirm still true" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete fact" })).toHaveCount(0);
  await expect(page.getByText("The compliance check reads Certifications in every answer")).toBeVisible();
});
