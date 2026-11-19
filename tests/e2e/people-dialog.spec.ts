import { expect, test, type Page } from "@playwright/test";

/**
 * D-515: a deal owner's edit window on People fits its width with either answer length chosen, at a laptop's
 * width and a phone's, and the length they choose is saved (seed-deal-owner.ts). The meaning of each length
 * shows in the open list, not in the field, so the field never pushes the window past its edge.
 */
async function open(page: Page) {
  await page.getByRole("button", { name: "Edit Danielle (Dani) Smathers" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("a deal owner's edit window fits with either answer length, and the length saves", async ({ page }) => {
  for (const [width, speed] of [[400, "Full"], [1280, "Standard"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings/people");
    let dialog = await open(page);
    const body = dialog.locator("[data-slot=dialog-body]");
    const length = dialog.getByRole("combobox", { name: "Answer length on their RFPs" });
    await length.click();
    await page.getByRole("option", { name: new RegExp(`^${speed}`) }).click();
    await expect(length).toHaveText(new RegExp(`^${speed}`));

    expect(await body.evaluate((b) => b.scrollWidth <= b.clientWidth + 1), `the window never scrolls sideways at ${width} px`).toBe(true);
    const save = dialog.getByRole("button", { name: "Save" });
    const [box, edge] = [await save.boundingBox(), await dialog.boundingBox()];
    expect(box!.x + box!.width, `Save sits inside the window at ${width} px`).toBeLessThanOrEqual(edge!.x + edge!.width);

    await length.click();
    await expect(page.getByRole("option", { name: /^Full.*Every part answered in depth/ }), "the list says what Full means").toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();

    await save.click();
    await expect(dialog).toBeHidden();
    await page.reload();
    dialog = await open(page);
    await expect(dialog.getByRole("combobox", { name: "Answer length on their RFPs" })).toHaveText(new RegExp(`^${speed}`));
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
});
