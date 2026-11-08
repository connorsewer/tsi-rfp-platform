import { chromium } from "@playwright/test";
import fs from "node:fs";
const ids = JSON.parse(fs.readFileSync("/tmp/claude-0/shots/ids.json", "utf8"));
const base = "http://127.0.0.1:3300", out = "/tmp/claude-0/shots/more";
fs.mkdirSync(out, { recursive: true });
const SGI = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const b = await chromium.launch();
for (const theme of ["light", "dark"]) {
  const ctx = await b.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2, colorScheme: theme, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  // 1. Expert item page.
  await p.goto(`${base}/r/${ids.token}`, { waitUntil: "networkidle" });
  await p.getByText("Licence renewals").first().click();
  await p.waitForLoadState("networkidle"); await p.waitForTimeout(800);
  await p.screenshot({ path: `${out}/expert-item-400-${theme}.png`, fullPage: true });
  // 3. Today.
  await p.goto(`${base}/today`, { waitUntil: "networkidle" });
  const act = p.getByText(/assigned to you/).first();
  if (await act.count()) { await act.scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }
  await p.screenshot({ path: `${out}/today-act-400-${theme}.png` });
  // 2. Save toast on Draft.
  await p.goto(`${base}/rfps/${SGI}/drafting?requirement=${ids.split}`, { waitUntil: "networkidle" });
  await p.screenshot({ path: `${out}/draft-before-400-${theme}.png` });
  await ctx.close();
}
await b.close();
