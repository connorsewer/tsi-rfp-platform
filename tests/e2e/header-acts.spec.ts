import { expect, test } from "@playwright/test";

/**
 * D-581 (page-frame.md, "Header acts at every width"): a page's acts share the title's row and its facts line runs
 * under both, so on a phone More sits beside the title on every Library tab, whatever the length of the facts line.
 */
test.use({ viewport: { width: 400, height: 860 } });

for (const path of ["/content/owners", "/content/facts"]) {
  test(`header acts share the title's row on ${path}`, async ({ page }) => {
    await page.goto(path);
    const header = page.locator("#main header").first();
    const title = header.getByRole("heading", { level: 1 });
    const more = header.getByRole("button", { name: /More/ }).first();
    const facts = header.locator("[data-slot=page-facts]");
    const [t, m, f] = await Promise.all([title.boundingBox(), more.boundingBox(), facts.boundingBox()]);
    // More's middle is inside the title's first line band, and above the facts line.
    expect(m!.y + m!.height / 2).toBeLessThan(t!.y + t!.height);
    expect(m!.y + m!.height).toBeLessThanOrEqual(f!.y + 1);
  });
}

test("a primary act stays above the facts line on /intake", async ({ page }) => {
  await page.goto("/intake");
  const header = page.locator("#main header").first();
  const title = header.getByRole("heading", { level: 1 });
  const primary = header.getByText(/Decide the oldest/).first();
  const facts = header.locator("[data-slot=page-facts]");
  const [t, p, f] = await Promise.all([title.boundingBox(), primary.boundingBox(), facts.boundingBox()]);
  // Two acts and the primary do not fit beside the title at 400 px, so they wrap as one group under it, still above the facts line.
  expect(p!.y).toBeGreaterThanOrEqual(t!.y);
  expect(p!.y + p!.height).toBeLessThanOrEqual(f!.y + 1);
});

test("at phone width More is its dots alone, so a primary and two acts keep one row (D-618)", async ({ page }) => {
  await page.goto("/intake");
  const header = page.locator("#main header").first();
  const more = header.getByRole("button", { name: "More" }).first();
  const secondary = header.getByRole("button", { name: "New intake" });
  const primary = header.getByText(/Decide the oldest/).first();
  for (const part of [more, secondary, primary]) await expect(part).toBeVisible();
  const boxes = await Promise.all([more, secondary, primary].map((b) => b.boundingBox()));
  const mids = boxes.map((b) => b!.y + b!.height / 2);
  expect(Math.max(...mids) - Math.min(...mids)).toBeLessThan(2);
  // The word stays for a screen reader only, so the trigger is about as wide as it is tall.
  expect(boxes[0]!.width).toBeLessThan(boxes[0]!.height * 1.5);
});

test("where More is the only act at phone width it keeps its word (D-618)", async ({ page }) => {
  await page.goto("/content/facts");
  await expect(page.locator("#main header").first().getByRole("button", { name: "More" }).first()).toContainText("More");
  await expect(page.locator("#main header").first().getByText("More", { exact: true }).first()).toBeVisible();
});

test("a long title keeps three fifths of the row and the acts wrap under it", async ({ page }) => {
  await page.goto("/intake");
  const header = page.locator("#main header").first();
  const title = header.getByRole("heading", { level: 1 });
  // No page has a long title beside acts yet; the rule must hold for the first one, so the test lengthens this one.
  // Change the words only once the page is live, so a late render cannot swap the heading out from under the measure.
  await page.waitForLoadState("networkidle");
  await title.evaluate((h) => (h.textContent = "Response to the request for proposals for collection and recovery services, all regions and lines"));
  const row = title.locator("xpath=../..");
  const more = header.getByRole("button", { name: /More/ }).first();
  const facts = header.locator("[data-slot=page-facts]");
  // Measure only once each part is drawn; a box read before then is null.
  for (const part of [title, more, facts]) await expect(part).toBeVisible();
  const [r, t, m, f] = await Promise.all([row.boundingBox(), title.boundingBox(), more.boundingBox(), facts.boundingBox()]);
  expect(t!.width).toBeGreaterThanOrEqual(r!.width * 0.6 - 1);
  expect(m!.y).toBeGreaterThanOrEqual(t!.y + t!.height - 1);
  expect(m!.y + m!.height).toBeLessThanOrEqual(f!.y + 1);
});
