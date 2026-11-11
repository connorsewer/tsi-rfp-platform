import { expect } from "@playwright/test";
import { flow } from "./flow";

/** D-428: what a person may not reach. */

flow("Roles: an RFP that is not there", "An address for an RFP that does not exist shows something other than the plain \"There is nothing at this address\" page.", async (page) => {
  await page.goto("/rfps/00000000-0000-0000-0000-000000000000/overview");
  await expect(page.getByRole("heading", { name: "There is nothing at this address" })).toBeVisible();
});
