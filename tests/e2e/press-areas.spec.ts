import { expect, test } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { open, PAGES, SGI } from "./every-page";
import { PRESS_AREAS_LEFT } from "./press-areas-left";
import { NEWCOMER, signInNewcomer } from "./second-person";

/**
 * D-373 (layout.md › Hit areas, D-293). On a touch screen at 400 px, every control a person presses is 44 px tall,
 * by its own box or by the invisible press area (`HIT_AREA`, `HIT_Y`) drawn after it. Left out, as layout.md says:
 * an xs button, which stays 24 px in tight rows; a link inside a line of text; and anything hidden or 1 px (the skip link
 * until it has focus). The kinds of control short of 44 px when the rule came in are listed in press-areas-left.ts, by
 * page (a kind is the element, its role and slot, and its height, so a list's rows are one kind however many there are,
 * and earlier tests that add or remove rows do not move it). A new kind fails and names an example; a kind that is
 * gone asks to be taken off the list, so the list only goes down.
 */
test.use({ viewport: { width: 400, height: 860 }, hasTouch: true });

/** "/rfps/<id>/plan" reads "/rfps/[sgi]/plan". */
const key = (path: string) => path.replace(SGI, "[sgi]");

/**
 * The presses under `root` on the open page: each kind short of 44 px with its first example, and every control as
 * "kind height (why left out)". Run in the page.
 */
function measure(root: string) {
  const out: Array<{ kind: string; example: string }> = [];
  const all: string[] = [];
  const presses = document.querySelector(root)!.querySelectorAll<HTMLElement>(
    'button, a[href], [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="menuitem"], input[type="checkbox"], input[type="radio"], summary',
  );
  for (const el of presses) {
    const role = el.getAttribute("role");
    const slot = el.dataset.slot;
    const base = `${el.tagName.toLowerCase()}${role ? `[role=${role}]` : ""}${slot ? `[${slot}]` : ""}`;
    const tall = Math.round(el.getBoundingClientRect().height);
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) {
      all.push(`${base} ${tall}px (hidden or inert)`);
      continue;
    }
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
    all.push(`${base} ${Math.round(height)}px`);
    if (height >= 43.5) continue;
    // A kind, not each one: a list's rows are one kind however many rows the data has.
    const kind = `${base} ${Math.round(height)}px`;
    const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.tagName).replace(/\s+/g, " ").trim().slice(0, 60);
    out.push({ kind, example: `“${name}”` });
  }
  return { out, all };
}

test("every control is a 44 px press on a phone", async ({ browser }) => {
  test.setTimeout(PAGES.length * 15_000);
  const context = await browser.newContext({ storageState: E2E.storageState, viewport: { width: 400, height: 860 }, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), "touch reads as a coarse pointer").toBe(true);
  /** Each kind of short control, by page: "/content · a 22px", with the first one found as the example. */
  const found = new Map<string, string>();
  /** Every control on each page, as "kind height (why left out)", to say what a kind gone from the list became. */
  const seen = new Map<string, string[]>();
  for (const path of PAGES) {
    await test.step(path, async () => {
      await open(page, path);
      const short = await page.evaluate(measure, "body");
      seen.set(key(path), short.all);
      for (const s of short.out) if (!found.has(`${key(path)} · ${s.kind}`)) found.set(`${key(path)} · ${s.kind}`, s.example);
    });
  }
  await context.close();
  // PRESS_AREAS_LIST=1 prints what was found, to start press-areas-left.ts again after a page is rebuilt.
  if (process.env.PRESS_AREAS_LIST) console.log(JSON.stringify([...found.keys()].sort(), null, 2));
  const left = new Set(PRESS_AREAS_LEFT);
  const more = [...found].filter(([k]) => !left.has(k)).map(([k, example]) => `${k}, like ${example}`);
  expect(more, "controls under 44 px on a phone: make them 44 px tall, or give them HIT_AREA or HIT_Y").toEqual([]);
  // A kind gone from a page: say what that page has now of the same element, role and slot (taller, or left out).
  const fewer = PRESS_AREAS_LEFT.filter((k) => !found.has(k)).map((k) => {
    const [page, kind] = k.split(" · ");
    const base = kind.replace(/ \d+px$/, "");
    const now = (seen.get(page) ?? []).filter((s) => s.startsWith(`${base} `));
    return `${k} (the page now has: ${now.length ? [...new Set(now)].join(", ") : "none"})`;
  });
  expect(fewer, "take these out of press-areas-left.ts").toEqual([]);
});

/**
 * Today's full welcome is what a new person sees first. It retires once a person records an act (onboarding.ts
 * welcomeRetired), and the e2e person records some in earlier specs, so it is read here as Neil, who never acts.
 */
test("the welcome a new person sees on Today is a 44 px press throughout", async ({ browser }) => {
  await signInNewcomer(browser);
  const context = await browser.newContext({ storageState: NEWCOMER, viewport: { width: 400, height: 860 }, hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page, "/today");
  const welcome = page.getByRole("region", { name: /^Welcome, / });
  await expect(welcome).toBeVisible();
  const short = await page.evaluate(measure, 'section[aria-labelledby="welcome-title"]');
  await context.close();
  expect(short.all.length, "the welcome has its controls").toBeGreaterThan(2);
  expect(short.out.map((s) => `${s.kind}, like ${s.example}`), "controls under 44 px in Today's welcome").toEqual([]);
});
