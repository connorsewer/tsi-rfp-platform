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
