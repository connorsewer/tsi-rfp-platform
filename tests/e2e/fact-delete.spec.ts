import { expect, test } from "@playwright/test";

/**
 * D-539. Delete fact in a fact's panel: the fact goes at once, the panel closes, and Undo on the toast puts it back.
 * Certifications never goes while it counts: its panel says why. D-551: the registry row it replaced does go. The test ends with the fact back, so the fixture reads as it did.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const FACT = "Partner / attorney network";

test("a fact deleted from its panel leaves the table, and Undo puts it back", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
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
  await page.getByRole("table", { name: "Facts registry" }).getByRole("row").filter({ hasText: "Certifications" }).first().click();
  await expect(page.getByRole("button", { name: "Confirm still true" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete fact" })).toHaveCount(0);
  await expect(page.getByText("The compliance check reads Certifications in every answer")).toBeVisible();
});

test("the registry Certifications row a decision record replaced can be deleted, and Undo puts it back (D-551)", async ({ page }) => {
  await page.goto("/content/facts", { waitUntil: "load" });
  const registry = page.getByRole("table", { name: "Facts registry" });
  const replaced = () => registry.getByRole("row").filter({ hasText: "Certifications" }).filter({ hasText: "Replaced by" });
  await replaced().first().click();
  await expect(page.getByRole("link", { name: /^SOC 2 Type II, FISMA/ }), "the panel says which row replaced it").toBeVisible();
  await page.getByRole("button", { name: "Delete fact" }).click();

  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Deleted the old Certifications row. The decision record still counts." });
  await expect(toast).toBeVisible();
  await expect(replaced()).toHaveCount(0);
  await expect(registry.getByRole("row").filter({ hasText: "Certifications" }).first(), "the decision record stays").toBeVisible();

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Certifications is back." })).toBeVisible();
  await expect(replaced().first()).toBeVisible();
});
