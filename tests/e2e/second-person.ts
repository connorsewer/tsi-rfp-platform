import fs from "node:fs";
import path from "node:path";
import type { Browser } from "@playwright/test";
import { E2E } from "../../playwright.config";

/**
 * People besides the e2e person, each signed in from an invite the seed made (seed-second-person.ts). An invite
 * can be used once, so the first spec that needs a person signs in and keeps the session in their file; the
 * others reuse it.
 *
 * Joanna, a second super admin, is for specs that record acts: they leave the e2e person's record as the seed
 * left it. Neil, a third, never acts: press-areas.spec.ts reads Today's full welcome as him, since the welcome
 * retires once a person records an act (onboarding.ts welcomeRetired).
 */
const dir = path.dirname(E2E.storageState);
export const JOANNA = path.join(dir, "joanna.json");
export const NEWCOMER = path.join(dir, "neil.json");

async function signIn(browser: Browser, invite: string, state: string, password: string) {
  if (fs.existsSync(state)) return;
  const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });
  await page.goto(fs.readFileSync(invite, "utf8"));
  await page.getByLabel("New password").fill(password);
  await page.getByLabel("Type it again").fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL("**/today");
  await page.context().storageState({ path: state });
  await page.context().close();
}

export const signInJoanna = (browser: Browser) => signIn(browser, E2E.inviteFile, JOANNA, "e2e-only-password-0002");
export const signInNewcomer = (browser: Browser) => signIn(browser, E2E.newcomerInviteFile, NEWCOMER, "e2e-only-password-0003");
