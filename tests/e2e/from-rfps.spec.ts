import { expect, test } from "@playwright/test";
import { open } from "./every-page";

/**
 * D-627: From RFPs opened with no bid named opens the newest bid in place and names it in the address, with no late
 * navigation. Deciding its last answer keeps that bid open, so Undo brings the answers back in view (seed-from-rfps.ts
 * makes sure a bid waits).
 */
test("a bid opened with none named stays open after its last answer is decided, and Undo brings them back", async ({ page }) => {
  await open(page, "/content/inbox");
  await expect(page).toHaveURL(/[?&]bid=/);
  const key = new URL(page.url()).searchParams.get("bid")!;
  const row = page.getByRole("navigation", { name: "Bids" }).locator(`a[href*="bid=${encodeURIComponent(key)}"]`);
  await expect(row).toHaveAttribute("aria-current", "page");
  const name = (await row.locator("span").first().textContent())!.trim();

  // The decision's own answer carries the new page. Asking for it again made every press wait for two pages.
  const again: string[] = [];
  page.on("request", (q) => {
    const url = new URL(q.url());
    if (q.method() === "GET" && url.pathname === "/content/inbox" && url.searchParams.get("bid") === key) again.push(q.url());
  });
  await page.getByRole("checkbox", { name: /^Select all/ }).click();
  const bar = page.getByRole("toolbar", { name: "Change the selected answers" });
  await bar.getByRole("button", { name: /^Reject / }).click();
  await bar.getByRole("group", { name: "Why reject it" }).getByRole("button").first().click();

  await expect(page.getByText(`${name}: all answers are decided.`)).toBeVisible();
  // The revalidate after the decision kept the same bid named and open.
  await expect.poll(() => new URL(page.url()).searchParams.get("bid")).toBe(key);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(`${name}: all answers are decided.`)).toBeVisible();
  expect(again).toEqual([]);

  await page.locator("[data-sonner-toast][data-front=true]").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("checkbox", { name: /^Select all/ })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("bid")).toBe(key);
});
