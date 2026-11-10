import { expect, test, type Page } from "@playwright/test";

/**
 * D-428. One flow of the weekly walk: its name, the plain sentence the report says when it fails (what a
 * person sees, and where), and the steps. Every fixed bug adds a flow.
 */
export function flow(title: string, sees: string, steps: (page: Page) => Promise<void>) {
  test(title, { annotation: { type: "sees", description: sees } }, async ({ page }) => {
    const broken: string[] = [];
    page.on("pageerror", (e) => broken.push(e.message.split("\n")[0]));
    await steps(page);
    // A flow that ends on Signet's error screen, or with a script error, fails.
    await expect(page.getByText("Something went wrong", { exact: false })).toHaveCount(0);
    expect(broken, "the page showed a script error").toEqual([]);
  });
}

/** The fixture's SGI RFP, in Draft with 84 requirements and answer 4.01 approved (tests/e2e/every-page.ts). */
export const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/** A press that lands before the page wakes does nothing, so press until what it opens shows. */
export async function pressUntil(press: () => Promise<unknown>, shows: () => Promise<unknown>) {
  await expect(async () => {
    await press();
    await shows();
  }).toPass({ timeout: 20_000 });
}

/** A flow the walk does not take yet: the report lists it under "Not walked yet", with no failure. */
export function notYet(title: string, why: string) {
  test.fixme(title, { annotation: { type: "sees", description: why } }, async () => {});
}
