import { expect, test } from "@playwright/test";

const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** D-650 (E-57): Start is part of the Overview, so the crumb reads Overview › Start and the stage bar lights the Overview tab. */
test("Start has one place: under the Overview", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/rfps/${RFP}/start`);
  const crumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumb.getByRole("link", { name: "Overview" })).toHaveAttribute("href", `/rfps/${RFP}/overview`);
  await expect(crumb.locator('[aria-current="page"]')).toHaveText("Start", { useInnerText: true });
  await expect(page.getByRole("navigation", { name: "Stages" }).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "true");
});
