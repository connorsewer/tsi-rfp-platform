import { expect, test } from "@playwright/test";
import { checkA11y } from "./axe";

/**
 * D-345: Help is at the bottom of the rail. It lists How do I… topics with a search box, and What is new,
 * with a dot on Help until What is new is opened in this browser.
 */

test("Help opens from the rail, finds a topic, and shows its steps", async ({ page }, testInfo) => {
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.getByRole("link", { name: /^Help/ }).first().click();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await page.getByLabel("Search the topics").fill("compliance matrix");
  await expect(page.getByText("2 topics match “compliance matrix”.")).toBeVisible();
  await page.getByText("How do I add a compliance matrix to the response?").click();
  const topic = page.locator("details#matrix");
  await expect(topic).toHaveAttribute("open", "");
  await expect(topic.getByRole("link", { name: /^Show me/ }).first()).toBeVisible();
  await checkA11y(page, "/help", testInfo);
});

test("a topic named in the address opens by itself", async ({ page }) => {
  await page.goto("/help#help");
  await expect(page.locator("details#help")).toHaveAttribute("open", "");
});

test("What is new lists changes by day, and opening it takes the dot off Help", async ({ page }, testInfo) => {
  await page.goto("/today");
  await page.evaluate(() => window.localStorage.removeItem("signet.whatsNewSeen"));
  await page.reload();
  // Nothing seen yet in this browser: Help has its dot.
  await expect(page.getByRole("link", { name: "Help, new changes" }).first()).toBeVisible();
  await page.goto("/help?view=new");
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
  await expect(page.getByRole("link", { name: "What is new" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("The dot on Help and the New marks are kept in this browser.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await expect(page.getByText("Earlier changes")).toBeVisible();
  await expect(page.getByRole("link", { name: "Help, new changes" })).toHaveCount(0);
  await checkA11y(page, "/help?view=new", testInfo);
});

test("on a phone, the groups are a row of chips", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 844 });
  await page.goto("/help");
  const chip = page.getByRole("button", { name: "Draft", exact: true });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-current", "true");
  const box = await chip.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(28);
});
