import { expect, test, type Page } from "@playwright/test";
import { open, SGI } from "./every-page";
import { findBreaks } from "./overflow";

/**
 * D-516: a person turns Lite on from an RFP's More menu, sees five tabs and Go or no-go over the same
 * pages, finds every view under its tab, and goes back to Full from the bar. The setting is the signed-in
 * person's own, so the test always leaves it on Full for the specs after it.
 */
const RFP = `/rfps/${SGI}`;
const bar = (page: Page) => page.getByRole("navigation", { name: "RFP", exact: true });

// A press on More views just after Escape or a move can land while the last menu is still closing, and the menu then
// never opens. Wait for it to close, then open it until it shows, so the test fails on a missing view, never on timing.
async function moreViews(page: Page) {
  const menu = page.getByRole("menu");
  await expect(async () => {
    await expect(menu).toBeHidden();
    await page.getByRole("button", { name: "More views" }).click();
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

async function backToFull(page: Page) {
  if (await bar(page).isVisible()) {
    await page.getByRole("button", { name: /^Use Full/ }).click();
    await expect(page.getByRole("navigation", { name: "Stages" })).toBeVisible();
  }
}

test("Lite shows four tabs over the same pages, and Full comes back on the same page", async ({ page }) => {
  await open(page, `${RFP}/drafting/registry`);
  try {
    await page.getByRole("button", { name: "More for this RFP" }).click();
    await page.getByRole("menuitem", { name: "Use Lite" }).click();
    await expect(bar(page)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${RFP}/drafting/registry$`));
    // Start carries its one number: SGI's open gates count there (P2b-2).
    await expect(bar(page).getByRole("link")).toHaveText([/^Start\d*$/, "Draft", "Sign-off", "Submit", "Go or no-go"]);
    // The facts registry sits under Draft; no second row of views, the breadcrumb names it.
    await expect(bar(page).getByRole("link", { name: "Draft" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Draft views" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Draft");
    // An RFP opens on Start in Lite.
    await open(page, RFP);
    await expect(page).toHaveURL(new RegExp(`${RFP}/start$`));
    await expect(bar(page).getByRole("link", { name: "Start" })).toHaveAttribute("aria-current", "page");
    // Plan folded into Start (upload-to-draft P2): an old link to Requirements opens it under Start, and the breadcrumb says so.
    await open(page, `${RFP}/requirements`);
    await expect(bar(page).getByRole("link", { name: "Start" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Requirements");
    // Submit holds Final QA and Debrief, so nothing in Full is out of reach.
    await bar(page).getByRole("link", { name: "Submit" }).click();
    // Every other view is in More views, grouped by tab, two presses from any page.
    await moreViews(page);
    await expect(page.getByRole("menuitem", { name: "Facts registry" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Checklist" }).click();
    await expect(page).toHaveURL(/\/submission$/);
    await expect(bar(page).getByRole("link", { name: "Submit" })).toHaveAttribute("aria-current", "page");
    // Every view in More views opens in Lite, two presses from here, and is then marked as the place you are.
    await moreViews(page);
    await expect(page.getByRole("menuitem", { name: /^Debrief/ })).toBeAttached();
    const names = await page.getByRole("menuitem").allTextContents();
    await page.keyboard.press("Escape");
    expect(names.length).toBeGreaterThanOrEqual(15);
    for (const raw of names) {
      const name = raw.replace("You are here", "").trim();
      await moreViews(page);
      await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
      await expect(bar(page)).toBeVisible();
      await moreViews(page);
      await expect(page.getByRole("menuitem", { name: new RegExp(`^${name}`) })).toHaveAttribute("aria-current", "page");
      await page.keyboard.press("Escape");
    }
    await moreViews(page);
    await page.getByRole("menuitem", { name: /^Checklist/ }).click();
    // At a computer width a long status ("Drafting 209 answers, 21 done") beside the bar never scrolls a tab out of sight: the status moves to
    // its own line first. The fixture runs no job, so this builds the status row by hand: it proves the bar's layout, not the live status.
    const status = "Drafting 209 answers, 21 done · reading the last file now";
    if (await page.locator("[data-chain]").count()) await page.locator("[data-chain]").first().evaluate((el, text) => void (el.textContent = text), status);
    else
      await page.evaluate((text) => {
        const row = document.querySelector('nav[aria-label="RFP"]')?.parentElement?.parentElement;
        const s = document.createElement("div");
        s.setAttribute("data-chain", "");
        s.className = "flex min-w-64 flex-1 basis-64 justify-end py-1.5 empty:hidden";
        s.textContent = text;
        row?.appendChild(s);
      }, status);
    expect(await bar(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: /^Use Full/ })).toBeInViewport();
    // More holds the same way back, which is always in view on a phone.
    await page.getByRole("button", { name: "More for this RFP" }).click();
    await expect(page.getByRole("menuitem", { name: "Use Full" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await findBreaks(page)).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: /^Use Full/ }).click();
    await expect(page.getByRole("navigation", { name: "Stages" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${RFP}/submission$`));
  } finally {
    await backToFull(page);
  }
});
