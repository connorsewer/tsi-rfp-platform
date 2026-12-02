import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

/**
 * Every visited page is read by axe (WCAG 2.0 A and AA, 2.1 AA, 2.2 AA; no best practices, nothing
 * experimental) and compared with tests/e2e/axe-baseline.json: today's violations, keyed by route
 * pattern and rule with how many elements break it. A pair the baseline lacks, or a count above it,
 * fails. The baseline only ever shrinks, by hand, in the PR that fixes a row; an @axe-core bump
 * re-baselines in its own PR. Targets and snippets go to the report, never the key, so a markup change
 * never makes an old violation read as new.
 *
 *   E2E_AXE_WRITE=1 npm run e2e    # writes today's violations as the baseline (teardown.ts)
 */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const BASELINE = path.join(__dirname, "axe-baseline.json");
type Baseline = Record<string, Record<string, number>>;

const baseline = (): Baseline => (fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")) as { routes: Baseline }).routes : {});
const seenFile = () => path.join(process.env.E2E_DIR!, "axe-seen.json");

/**
 * Waits until nothing is fading or moving: no popup in its first or last frame (Base UI's
 * data-starting-style / data-ending-style) and no finite animation or transition running on the clock. Endless
 * ones (a spinner) and scroll-driven ones (the scroll fades, which follow the scroll, not time)
 * do not hold it. Axe reads colours as drawn, so a dialog part-way through its fade
 * reads as low contrast (app.spec.ts's retention warning flaked that way).
 */
async function stillness(page: Page) {
  const still = () =>
    !document.querySelector("[data-starting-style],[data-ending-style]") &&
    document.getAnimations().every((a) => a.playState !== "running" || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity);
  await page.waitForFunction(still, undefined, { timeout: 10_000 }).catch((e: Error) => {
    throw new Error(`The page kept moving for 10 s: a popup or a timed animation never finished. ${e.message}`);
  });
}

/** Reads the page with axe once it shows `ready` (a landmark or heading) and has stopped moving, and holds it to the baseline. */
export async function checkA11y(page: Page, route: string, testInfo: TestInfo) {
  await stillness(page);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  const counts: Record<string, number> = {};
  for (const v of results.violations) counts[v.id] = v.nodes.length;
  await testInfo.attach(`axe ${route}`, {
    contentType: "application/json",
    body: JSON.stringify(results.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")), html: v.nodes.map((n) => n.html.slice(0, 300)) })), null, 2),
  });

  if (process.env.E2E_AXE_WRITE) {
    const seen: Baseline = fs.existsSync(seenFile()) ? JSON.parse(fs.readFileSync(seenFile(), "utf8")) : {};
    seen[route] = Object.fromEntries(Object.keys({ ...seen[route], ...counts }).map((rule) => [rule, Math.max(seen[route]?.[rule] ?? 0, counts[rule] ?? 0)]));
    fs.writeFileSync(seenFile(), JSON.stringify(seen));
    return;
  }
  const allowed = baseline()[route] ?? {};
  const over = Object.entries(counts)
    .filter(([rule, n]) => n > (allowed[rule] ?? 0))
    .map(([rule, n]) => `${rule}: ${n} element(s), baseline ${allowed[rule] ?? 0}`);
  expect(over, `New accessibility violations on ${route} (details in the report's "axe ${route}" attachment)`).toEqual([]);
}

/** With E2E_AXE_WRITE set, the violations the run saw become tests/e2e/axe-baseline.json. */
export function writeBaselineIfAsked() {
  if (!process.env.E2E_AXE_WRITE || !fs.existsSync(seenFile())) return;
  const seen: Baseline = JSON.parse(fs.readFileSync(seenFile(), "utf8"));
  const routes = Object.fromEntries(
    Object.keys(seen)
      .sort()
      .map((r) => [r, Object.fromEntries(Object.entries(seen[r]).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)))])
      .filter(([, rules]) => Object.keys(rules).length),
  );
  const axeVersion = (JSON.parse(fs.readFileSync(require.resolve("axe-core/package.json"), "utf8")) as { version: string }).version;
  fs.writeFileSync(BASELINE, JSON.stringify({ note: "G-31. Today's axe violations by route pattern and rule (element counts). Only ever shrinks, by hand.", axe_core: axeVersion, tags: AXE_TAGS, routes }, null, 2) + "\n");
}
