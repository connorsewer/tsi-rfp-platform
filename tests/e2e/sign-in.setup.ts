import { expect, test as setup } from "@playwright/test";
import { E2E } from "../../playwright.config";
import { checkA11y } from "./axe";

/**
 * G-31. The first super admin claims sign-in through the form, as on a fresh workspace: the key is the
 * site password the runner made (playwright.config.ts), read from the environment and never printed.
 * The signed-in session is saved for every spec after this one.
 */
setup("set up sign-in as the first super admin", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await checkA11y(page, "/sign-in", testInfo);

  await page.getByLabel("Your name").fill("Avery Browser-Check");
  await page.getByLabel("Work email").fill("avery.e2e@example.com");
  await page.getByLabel("Your new password").fill("e2e-only-password-0001");
  await page.getByLabel("Site password").fill(process.env.E2E_SITE_PASSWORD!);
  await page.getByRole("button", { name: "Set up and sign in" }).click();

  await page.waitForURL("**/people");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.context().storageState({ path: E2E.storageState });
});
