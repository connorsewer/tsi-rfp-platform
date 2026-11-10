/**
 * Screenshots for a design review: each page in light and dark, at 1280 and 400 px wide, the whole page.
 * UI work tool, not part of the app. Run it against the built app on the UI fixture:
 *
 *   npm run build && scripts/fixture-server.sh 3300 /tmp/fixture.sqlite      # in another shell
 *   npx tsx scripts/design-shots.ts --out <dir> --db /tmp/fixture.sqlite [--wave 1 | --pages /today,/rfps] [--base http://127.0.0.1:3300]
 *
 * One state for every shot. `--db` names the server's database (read only here). Before the first
 * shot the shooter counts every table's rows, and after each page it counts again; if a page load
 * wrote a row it didn't expect (a workflow event, an AI run, a draft, a decision), the run fails
 * naming the table, how many rows were added and the page they first showed after, so the shots
 * can't be trusted as one state. The page loads known to write in the background are named in
 * `KNOWN_WRITES` and reported, not failed.
 *
 * `--wave` shoots the pages src/lib/design/v2-coverage.ts gives that wave (`--wave v2` the ones done);
 * with neither flag it shoots every page. A page with an id in its path other than the fixture's RFP
 * or its department page (Finance, named `people-departments-finance`) is skipped unless named in `--pages`. Files are named <page>-<width>-<theme>.png.
 *
 * Signed-out pages (P-14). Every shot is taken in a fresh context with no session, so /sign-in shows only
 * when the server has sign-in on; with it off the page redirects to Today and used to be saved as if it
 * were the sign-in screen. A signed-out page that lands elsewhere is now skipped with the reason. To shoot it:
 *
 *   SIGN_IN=on SITE_PASSWORD=<any> scripts/fixture-server.sh 3300 /tmp/fixture.sqlite
 *   DESIGN_SHOTS_SITE_PASSWORD=<the same> npx tsx scripts/design-shots.ts --out <dir> --pages /sign-in
 *
 * A fresh workspace shows "Set up sign-in" first; with DESIGN_SHOTS_SITE_PASSWORD set, a throwaway
 * context claims it as a first super admin, so the shots are of the "Sign in" form people see.
 * `--packet /r/<token>` adds the expert packet (the whole page, reply form included) as `expert-packet`.
 *
 * The numbers (PR 6, the type review's guard): for each shot the run writes `metrics.json` and prints, per page and
 * width in light, the distinct text styles (size, weight and colour together), the share of characters at 13 px or
 * less and at 12 px or less, the share in grey, and how far down the first row and the page's primary act sit. A PR
 * that makes one of them worse says why.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import Database from "better-sqlite3";
import { PAGE_COVERAGE } from "@/lib/design/v2-coverage";

// The fixture's Saskatchewan RFP (seed-ui-fixture.ts), the same one tests/e2e opens.
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const out = arg("out");
if (!out) {
  console.error("Name a folder: --out <dir>");
  process.exit(1);
}
const base = arg("base") ?? "http://127.0.0.1:3300";
const dbPath = arg("db") ?? process.env.DATABASE_PATH;
if (!dbPath || !fs.existsSync(dbPath)) {
  console.error(`Name the server's database: --db <path> (the one given to scripts/fixture-server.sh)${dbPath ? `; ${dbPath} doesn't exist` : ""}.`);
  process.exit(1);
}

/**
 * Rows a page load writes on purpose, in the background, with what writes them. They're left out
 * of the count and reported, so a shoot isn't failed for them. Anything else a page adds fails it.
 */
const KNOWN_WRITES: Record<string, { why: string; where?: string }> = {
  // Library › Facts and Draft › Facts registry bring the answers' fact links up to date, model-free, at most once a minute (lib/library/fact-links.ts maybeRefreshFactLinks).
  fact_links: { why: "fact links refreshed by Library › Facts or Draft › Facts registry" },
  // Draft looks for reworded questions in the background (D-124, lib/write/reworded.ts maybeLinkReworded): one job row, and a judge run per pair (it fails with no model key).
  jobs: { why: "the reworded-questions pass Draft starts", where: "kind = 'reworded_questions'" },
  ai_runs: { why: "the judge's reads for the reworded-questions pass", where: "kind = 'judge' and correlation_id like 'reworded-%'" },
  // The gateway's settings and the background health record (a failed reworded pass, the reminder check's tick).
  settings: { why: "AI gateway settings and background health", where: "key like 'ai_gateway.%' or key = 'background_health'" },
};

type Counts = Map<string, { rows: number; known: number }>;
const fixture = new Database(dbPath, { readonly: true, fileMustExist: true });
const tables = (fixture.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and sql not like 'CREATE VIRTUAL%' order by name`).all() as Array<{ name: string }>).map((t) => t.name);
function countRows(): Counts {
  const out: Counts = new Map();
  for (const t of tables) {
    const known = KNOWN_WRITES[t];
    const all = (fixture.prepare(`select count(*) as n from "${t}"`).get() as { n: number }).n;
    const ok = known ? (known.where ? (fixture.prepare(`select count(*) as n from "${t}" where ${known.where}`).get() as { n: number }).n : all) : 0;
    out.set(t, { rows: all - ok, known: ok });
  }
  return out;
}
/** Tables whose rows moved since `before`, unexpected ones and known ones apart. */
function moved(before: Counts, after: Counts) {
  const unexpected: Array<{ table: string; from: number; to: number }> = [];
  const known: Array<{ table: string; from: number; to: number }> = [];
  for (const [t, a] of after) {
    const b = before.get(t) ?? { rows: 0, known: 0 };
    if (a.rows !== b.rows) unexpected.push({ table: t, from: b.rows, to: a.rows });
    if (a.known !== b.known) known.push({ table: t, from: b.known, to: a.known });
  }
  return { unexpected, known };
}
const wave = arg("wave");

// A department's page (D-409), shot by a stable key, never by whatever id a fresh fixture mints (D-449, X-36): Finance, or the
// first department by its order when the fixture has none with that key.
const department = fixture.prepare(`select department_id, coalesce(key, name) as key from departments where archived_at is null order by (key = 'finance') desc, sort, name limit 1`).get() as { department_id: string; key: string } | undefined;

function pagesFromCoverage(): string[] {
  return Object.entries(PAGE_COVERAGE)
    .filter(([, c]) => c !== "redirect" && (wave === undefined || String(c) === wave))
    .map(([route]) => `/${route.replace("[rfp_id]", SGI).replace("[department_id]", department?.department_id ?? "[department_id]")}`)
    .filter((url) => !/\[/.test(url));
}

const packet = arg("packet");
const pages = [...(arg("pages")?.split(",") ?? pagesFromCoverage()), ...(packet ? [packet] : [])];
// Pages a signed-in person is redirected away from: a shot of where they land is not a shot of the page.
const SIGNED_OUT = /^\/(sign-in|welcome|r)(\/|$|\?)/;
const name = (url: string) => (packet && url === packet ? "expert-packet" : department ? url.replace(department.department_id, department.key.toLowerCase().replace(/\W+/g, "-")) : url).replace(/^\//, "").replace(`rfps/${SGI}/`, "rfp-").replace(/[/?=&]+/g, "_") || "root";

type Measured = { styles: number; small: number; tiny: number; grey: number; rowY: number | null; actY: number | null };

/**
 * One shot's numbers, read in the page. Every visible text node counts by its characters; a style is size, weight and
 * colour together. Grey is the two grey text tokens. The first row is a table's first body row or a list row
 * (`data-row`); the act is the first ink primary button. Both are measured from the top of the document.
 */
const MEASURE = (): Measured => {
  const probe = document.createElement("span");
  document.body.append(probe);
  probe.className = "text-muted-foreground";
  const muted = getComputedStyle(probe).color;
  probe.className = "text-tertiary";
  const tertiary = getComputedStyle(probe).color;
  probe.remove();
  const styles = new Set<string>();
  let all = 0;
  let small = 0;
  let tiny = 0;
  let grey = 0;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const chars = (node.textContent ?? "").replace(/\s+/g, "").length;
    const el = node.parentElement;
    if (!chars || !el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("[aria-hidden=true], .sr-only")) continue;
    const cs = getComputedStyle(el);
    const size = parseFloat(cs.fontSize);
    styles.add(`${size}/${cs.fontWeight}/${cs.color}`);
    all += chars;
    if (size <= 13) small += chars;
    if (size <= 12) tiny += chars;
    if (cs.color === muted || cs.color === tertiary) grey += chars;
  }
  // No helper function in here: tsx names functions with a helper the page doesn't have.
  const row = document.querySelector("main tbody tr, main [data-row]");
  const act = document.querySelector('main [data-slot="button"].bg-primary');
  return {
    styles: styles.size,
    small: all ? small / all : 0,
    tiny: all ? tiny / all : 0,
    grey: all ? grey / all : 0,
    rowY: row ? row.getBoundingClientRect().top + window.scrollY : null,
    actY: act ? act.getBoundingClientRect().top + window.scrollY : null,
  };
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const sitePassword = process.env.DESIGN_SHOTS_SITE_PASSWORD;
  if (sitePassword && pages.some((u) => u.startsWith("/sign-in"))) {
    const claim = await browser.newContext();
    const form = await claim.newPage();
    await form.goto(base + "/sign-in", { waitUntil: "load" });
    if (await form.getByLabel("Site password").count()) {
      await form.getByLabel("Your name").fill("Avery Shots");
      await form.getByLabel("Work email").fill("avery.shots@example.com");
      await form.getByLabel("Your new password").fill("design-shots-only-0001");
      await form.getByLabel("Site password").fill(sitePassword);
      await form.getByRole("button", { name: "Set up and sign in" }).click();
      await form.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
    }
    await claim.close();
  }
  // Counted after the sign-in claim above, which is the shooter's own write.
  const start = countRows();
  let last = start;
  const firstSeen = new Map<string, string>();
  /** Counts again after a page, and notes the first page each table moved after. */
  const seen = (label: string) => {
    const now = countRows();
    const step = moved(last, now);
    for (const m of [...step.unexpected, ...step.known]) if (!firstSeen.has(m.table)) firstSeen.set(m.table, label);
    last = now;
  };
  const metrics: ({ page: string; width: number; theme: string } & Measured)[] = [];
  for (const theme of ["light", "dark"] as const) {
    for (const width of [1280, 400]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 2 });
      await context.addCookies([{ name: "tsi_rail", value: "expanded", url: base }]);
      const page = await context.newPage();
      for (const url of pages) {
        const response = await page.goto(base + url, { waitUntil: "load" }).catch(() => null);
        if (!response || response.status() >= 400) {
          console.log(`skipped ${url} (${response?.status() ?? "no answer"})`);
          seen(`${url} (${width} ${theme})`);
          continue;
        }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(800);
        // A redirect from a streamed page lands client-side, so the address is read after the wait.
        const landed = new URL(page.url()).pathname;
        if (landed !== url.split("?")[0]) {
          if (SIGNED_OUT.test(url)) {
            console.log(`skipped ${url} (redirected to ${landed}: is the server running with SIGN_IN=on?)`);
            seen(`${url} (${width} ${theme})`);
            continue;
          }
          console.log(`note: ${url} landed on ${landed}`);
        }
        // The page scrolls inside the work panel (or a pane in it), not the window, so the window grows by
        // what the longest scroller holds beyond its height.
        const extra = await page.evaluate(() => {
          let most = 0;
          for (const el of Array.from(document.querySelectorAll("*"))) {
            const overflow = getComputedStyle(el).overflowY;
            if ((overflow === "auto" || overflow === "scroll") && el.clientHeight > 300) most = Math.max(most, el.scrollHeight - el.clientHeight);
          }
          return most;
        });
        if (extra > 0) await page.setViewportSize({ width, height: Math.min(900 + extra, 8000) });
        metrics.push({ page: url, width, theme, ...(await page.evaluate(MEASURE)) });
        // fullPage: a page that scrolls the window (the expert packet, sign-in) is shot whole, not cut at the viewport (P-14).
        await page.screenshot({ path: path.join(out, `${name(url)}-${width}-${theme}.png`), fullPage: true });
        await page.setViewportSize({ width, height: 900 });
        seen(`${url} (${width} ${theme})`);
      }
      await context.close();
    }
  }
  await browser.close();
  // A background write can land after the last page; give it a moment before the last count.
  await new Promise((r) => setTimeout(r, 2_000));
  const { unexpected, known } = moved(start, countRows());
  fixture.close();
  fs.writeFileSync(path.join(out, "metrics.json"), JSON.stringify(metrics, null, 1));
  const pct = (n: number) => `${Math.round(n * 100)}%`.padStart(5);
  const y = (n: number | null) => (n === null ? "    -" : String(Math.round(n)).padStart(5));
  console.log(`\n${"page".padEnd(44)} width styles  <=13  <=12  grey  row y  act y`);
  for (const m of metrics.filter((m) => m.theme === "light"))
    console.log(`${m.page.replace(/^\/rfps\/[^/]+\//, "rfp › ").slice(0, 43).padEnd(44)} ${String(m.width).padStart(5)} ${String(m.styles).padStart(6)} ${pct(m.small)} ${pct(m.tiny)} ${pct(m.grey)} ${y(m.rowY)}  ${y(m.actY)}`);
  for (const k of known) console.log(`note: ${k.table} ${k.to - k.from >= 0 ? "+" : ""}${k.to - k.from} (${k.from} → ${k.to}): ${KNOWN_WRITES[k.table].why}; first after ${firstSeen.get(k.table) ?? "the last page"}`);
  console.log(`${pages.length} pages, 4 shots each, in ${out}`);
  if (unexpected.length) {
    console.error(`\nFAILED: the database changed while the shots were taken, so they don't show one state.`);
    for (const u of unexpected) console.error(`  ${u.table}: ${u.to - u.from >= 0 ? "+" : ""}${u.to - u.from} rows (${u.from} → ${u.to}), first after ${firstSeen.get(u.table) ?? "the last page"}`);
    console.error(`Find what wrote them before trusting these shots. A page load that writes on purpose goes in KNOWN_WRITES with what writes it.`);
    process.exit(1);
  }
})();
