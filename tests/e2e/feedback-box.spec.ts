import { expect, test } from "@playwright/test";

/**
 * D-344: the Feedback box opens at once, and the picture comes in beside it. On 28 Oct the box waited for the
 * picture code to load from a slow server, and the button stayed busy for good (Nikki).
 */

test("the box opens at once and takes the picture beside it", async ({ page }) => {
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.getByRole("button", { name: "Send feedback" }).click();
  const box = page.getByRole("dialog", { name: "Send feedback" });
  await expect(box).toBeVisible({ timeout: 1000 });
  // The picture lands, or the box says none was taken: never stuck.
  await expect(box.getByRole("img", { name: "The picture that goes with the note" }).or(box.getByText("No picture was taken."))).toBeVisible({ timeout: 10_000 });
});

test("a picture code load that never finishes still opens the box, and Send works", async ({ page }) => {
  // No load while idle, and every script asked for after the page is drawn hangs: the slow server of 28 Oct.
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
  });
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.route("**/_next/static/chunks/**", () => {});
  await page.getByRole("button", { name: "Send feedback" }).click();
  const box = page.getByRole("dialog", { name: "Send feedback" });
  await expect(box).toBeVisible({ timeout: 1000 });
  await expect(box.getByText("Taking a picture of the page.")).toBeVisible();
  await expect(box.getByText("If you send now, the note goes without the picture.")).toBeVisible();
  const send = box.getByRole("button", { name: "Send", exact: true });
  const before = await send.boundingBox();
  await expect(box.getByText("No picture was taken. You can paste a screenshot here, or add one.")).toBeVisible({ timeout: 10_000 });
  // The Picture area keeps one height, so Send has not moved.
  expect((await send.boundingBox())?.y).toBe(before?.y);
  await page.unroute("**/_next/static/chunks/**");
  await box.getByLabel("What happened, and what did you expect?").fill("D-344 test: Feedback with no picture.");
  await send.click();
  await expect(page.getByText("Sent to the team.")).toBeVisible();
});

test("on a phone, Send stays put when the picture comes in", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
  });
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  // A slow server: the picture code comes, late. Every part of it waits until 1.5 s after the press, however
  // many files the build splits it into: a wait per file added up to most of the 8 s capture limit on a slow runner.
  const lateUntil = Date.now() + 1500;
  await page.route("**/_next/static/chunks/**", async (route) => {
    await new Promise((r) => setTimeout(r, Math.max(0, lateUntil - Date.now())));
    await route.continue();
  });
  await page.getByRole("button", { name: "Send feedback" }).click();
  const box = page.getByRole("dialog", { name: "Send feedback" });
  await expect(box.getByText("Taking a picture of the page.")).toBeVisible();
  const send = box.getByRole("button", { name: "Send", exact: true });
  const before = await send.boundingBox();
  await expect(box.getByRole("img", { name: "The picture that goes with the note" })).toBeVisible({ timeout: 10_000 });
  await expect(box.getByRole("button", { name: "Remove picture" })).toBeVisible();
  expect((await send.boundingBox())?.y).toBe(before?.y);
});
