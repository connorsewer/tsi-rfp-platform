import { expect, test } from "@playwright/test";
import { JOANNA, signInJoanna } from "./second-person";

/**
 * D-371. An info icon opens its words on a tap, at phone width with touch on: a second tap closes
 * it, a tap outside closes it, and the act beside it still works through the icon's larger press area.
 * Downloading the Word document is an act, so this runs as the second super admin (second-person.ts).
 */
test.beforeAll(({ browser }) => signInJoanna(browser));
test.use({ viewport: { width: 400, height: 900 }, hasTouch: true, storageState: JOANNA });

test("an info tip opens and closes on a tap, and the act beside it still works", async ({ page }) => {
  await page.clock.install();
  await page.goto("/rfps");
  const href = await page.locator("#main a", { hasText: "FAU College of Medicine" }).first().getAttribute("href");
  await page.goto(`/rfps/${/\/rfps\/([^/?#]+)/.exec(href ?? "")![1]}/export`);

  const icon = page.getByRole("button", { name: "More about Review copy", exact: true });
  const tip = page.locator("[data-slot=tooltip-content]", { hasText: "Questions with no answer yet are listed at the end" });
  await expect(icon).toHaveAttribute("aria-expanded", "false");
  await page.waitForLoadState("networkidle");

  await icon.tap();
  await expect(tip).toBeVisible();
  // It stays open: the tap's own focus and emulated mouse events must not close it, nor any close delay they start.
  await page.clock.runFor(2_000);
  await expect(tip).toBeVisible();
  await expect(icon).toHaveAttribute("aria-expanded", "true");
  const box = await tip.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(15);
  expect(box!.x + box!.width).toBeLessThanOrEqual(385);

  await icon.tap();
  await expect(tip).toBeHidden();

  await icon.tap();
  await expect(tip).toBeVisible();
  await page.getByRole("heading", { level: 1 }).first().tap();
  await expect(tip).toBeHidden();

  // One open at a time: opening the next tip closes this one.
  await icon.tap();
  await expect(tip).toBeVisible();
  const next = page.getByRole("button", { name: /^More about (?!Review copy$)/ }).first();
  await next.tap();
  await expect(next).toHaveAttribute("aria-expanded", "true");
  await expect(tip).toBeHidden();
  await page.getByRole("heading", { level: 1 }).first().tap();
  await expect(next).toHaveAttribute("aria-expanded", "false");

  // Enter on the focused icon opens and closes it; Escape closes it. Whether a focus() from a script
  // opens the tip depends on the browser's focus-visible rules after the taps above, so the test waits
  // two frames for that to settle and then toggles from whatever state it finds.
  await icon.focus();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const before = (await icon.getAttribute("aria-expanded")) === "true" ? "true" : "false";
  const after = before === "true" ? "false" : "true";
  await page.keyboard.press("Enter");
  await expect(icon).toHaveAttribute("aria-expanded", after);
  await page.keyboard.press("Enter");
  await expect(icon).toHaveAttribute("aria-expanded", before);
  if (before !== "true") await page.keyboard.press("Enter");
  await expect(icon).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download the review copy" }).tap();
  expect((await download).suggestedFilename()).toMatch(/\.docx$/);
});
