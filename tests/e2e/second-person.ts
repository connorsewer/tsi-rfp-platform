import fs from "node:fs";
import path from "node:path";
import type { Browser } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * A second super admin, Joanna, for specs that record acts. An act by the e2e person retires Today's
 * welcome (onboarding.ts welcomeRetired), which press-areas.spec.ts counts, so a spec that saves runs as
 * her. The seed's invite (seed-second-person.ts) can be used once, so the first spec that needs her signs
 * in and keeps the session in JOANNA; the others reuse it.
 */
export const JOANNA = path.join(path.dirname(E2E.storageState), "joanna.json");

export async function signInJoanna(browser: Browser) {
  if (fs.existsSync(JOANNA)) return;
  const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });
  await page.goto(fs.readFileSync(E2E.inviteFile, "utf8"));
  await page.getByLabel("New password").fill("e2e-only-password-0002");
  await page.getByLabel("Type it again").fill("e2e-only-password-0002");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL("**/today");
  await page.context().storageState({ path: JOANNA });
  await page.context().close();
}
