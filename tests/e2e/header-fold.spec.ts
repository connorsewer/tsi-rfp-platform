import { expect, test } from "@playwright/test";

const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

/**
 * D-331: the RFP header never folds between a press and its release, or the list moves up under the pointer and the
 * release lands on another row. The hard moment is a scroll and a press while the page still loads: React then
 * finishes its waiting work inside the press, the fold with it. So the press here comes in the same task as the scroll,
 * at the first moment the header watches scrolls and the rows are there.
 */
test("a press right after a scroll, while the page still loads, does not fold the RFP header under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    const folded = () => document.querySelectorAll("[data-condensed]").length;
    let watching = false;
    let begun = false;
    const press = () => {
      const box = document.querySelector<HTMLElement>("#main tbody tr:nth-child(12) [role=checkbox]");
      if (begun || !watching || !box) return;
      let list = box.parentElement;
      while (list && (!/auto|scroll/.test(getComputedStyle(list).overflowY) || list.scrollHeight <= list.clientHeight)) list = list.parentElement;
      if (!list) return;
      begun = true;
      const pointer = (type: string) => box.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse" }));
      list.scrollTop = 400;
      list.dispatchEvent(new Event("scroll"));
      pointer("pointerdown");
      const atPress = folded();
      setTimeout(() => {
        Object.assign(window, { foldedInPress: [atPress, folded()] });
        pointer("pointerup");
      }, 500);
    };
    // The rows can come before or after the header starts to watch.
    new MutationObserver(press).observe(document, { subtree: true, childList: true });
    EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof add>) {
      add.apply(this, args);
      if (watching || args[0] !== "scroll" || !(this instanceof HTMLElement) || !this.querySelector("[data-tour=rfp-header]")) return;
      watching = true;
      setTimeout(press);
    };
  });
  await page.goto(`/rfps/${RFP}/requirements`);
  await page.waitForFunction(() => "foldedInPress" in window);
  expect(await page.evaluate(() => (window as unknown as { foldedInPress: number[] }).foldedInPress), "folded at the press, and before the release").toEqual([0, 0]);
  // The fold the scroll asked for comes after the release.
  await expect(page.locator("[data-condensed]")).toHaveCount(1);
});
