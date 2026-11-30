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
    const facts = header.locator("p").first();
    const [t, m, f] = await Promise.all([title.boundingBox(), more.boundingBox(), facts.boundingBox()]);
    // More's middle is inside the title's first line band, and above the facts line.
    expect(m!.y + m!.height / 2).toBeLessThan(t!.y + t!.height);
    expect(m!.y + m!.height).toBeLessThanOrEqual(f!.y + 1);
  });
}
