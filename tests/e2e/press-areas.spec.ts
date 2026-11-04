import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { open, PAGES, SGI } from "./every-page";
import { PRESS_AREAS_LEFT } from "./press-areas-left";

/**
 * D-373 (layout.md › Hit areas, D-293). On a touch screen at 400 px, every control a person presses is 44 px tall,
 * by its own box or by the invisible press area (`HIT_AREA`, `HIT_Y`) drawn after it. Left out, as layout.md says:
 * an xs button, which stays 24 px in tight rows; a link inside a line of text; and anything hidden or 1 px (the skip link
 * until it has focus). Controls short of 44 px when the rule came in are counted in press-areas-left.ts, by page, and
 * the count only goes down: a page with more fails and names its short controls, and a page with fewer asks for its
 * count to be lowered.
 */
test.use({ viewport: { width: 400, height: 860 }, hasTouch: true });

/** "/rfps/<id>/plan" reads "/rfps/[sgi]/plan". */
const key = (path: string) => path.replace(SGI, "[sgi]");

test("every control is a 44 px press on a phone", async ({ browser }) => {
  test.setTimeout(PAGES.length * 15_000);
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 860 }, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch reads as a coarse pointer").toBe(true);
  const found = new Map<string, number>();
  const names = new Map<string, string[]>();
  for (const path of PAGES) {
    await test.step(path, async () => {
      await open(page, path);
      const short = await page.evaluate(() => {
        const out: Array<{ name: string; size: string }> = [];
        const presses = document.querySelectorAll<HTMLElement>(
          'button, a[href], [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="menuitem"], input[type="checkbox"], input[type="radio"], summary',
        );
        for (const el of presses) {
          if (el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
          const style = getComputedStyle(el);
          if (style.visibility === "hidden" || style.display === "none") continue;
          const box = el.getBoundingClientRect();
          if (box.width <= 2 || box.height <= 2) continue;
          if (el.dataset.size === "xs") continue;
          // A link inside a line of text is pressed where the words are (WCAG 2.5.8's inline exception).
          if (el.tagName === "A" && style.display === "inline") continue;
          let height = box.height;
          const after = getComputedStyle(el, "::after");
          if (after.content !== "none" && after.position === "absolute") height = Math.max(height, parseFloat(after.height) || 0);
          if (height >= 43.5) continue;
          const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.tagName).replace(/\s+/g, " ").trim().slice(0, 60);
          out.push({ name, size: `${Math.round(box.width)}×${Math.round(height)}` });
        }
        return out;
      });
      found.set(key(path), short.length);
      names.set(key(path), short.map((s) => `“${s.name}” ${s.size}`));
    });
  }
  await context.close();
  // PRESS_AREAS_LIST=1 prints what was found, to start press-areas-left.ts again after a page is rebuilt.
  if (process.env.PRESS_AREAS_LIST) console.log(JSON.stringify(Object.fromEntries([...found].filter(([, n]) => n > 0).sort()), null, 2));
  const more = [...found].filter(([k, n]) => n > (PRESS_AREAS_LEFT[k] ?? 0)).map(([k, n]) => `${k}: ${n}, allowed ${PRESS_AREAS_LEFT[k] ?? 0}: ${names.get(k)!.join(", ")}`);
  expect(more, "controls under 44 px on a phone: make them 44 px tall, or give them HIT_AREA or HIT_Y").toEqual([]);
  const fewer = Object.entries(PRESS_AREAS_LEFT).filter(([k, n]) => (found.get(k) ?? 0) < n).map(([k, n]) => `${k}: ${n} → ${found.get(k) ?? 0}`);
  expect(fewer, "lower these in press-areas-left.ts").toEqual([]);
});
