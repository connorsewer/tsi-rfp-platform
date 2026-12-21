import fs from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { flow } from "./flow";

/** D-428: the expert's review link, signed out as an expert is, with odd reasons. */

const linkFile = () => process.env.E2E_REVIEW_LINK_FILE ?? path.join(process.env.E2E_DIR ?? "", "review-link.txt");

async function sayWhatToChange(page: Page, reason: string) {
  await page.context().clearCookies();
  await page.goto(fs.readFileSync(linkFile(), "utf8").trim());
  await page.getByRole("button", { name: "Review this answer" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Something’s wrong" }).click();
  await page.getByRole("radio", { name: "Send back with a question" }).check();
  await page.getByRole("textbox", { name: /^Reason/ }).fill(reason);
  await page.getByRole("button", { name: /^Record your review/ }).click();
}

flow("Expert link: an empty reason, then a 10,000-character reason", "On an expert's review link, an empty reason is taken, a long reason makes the page show an error, or the link can change the review after it was recorded.", async (page) => {
  await sayWhatToChange(page, "");
  // Nothing is recorded without a reason: the sheet stays open and says so.
  await expect(page.getByRole("dialog").getByText("Say why. Your reason stays on the record.")).toBeVisible();
  const long = "Please check this figure again. ".repeat(320).slice(0, 10_000);
  await sayWhatToChange(page, long);
  // Recorded: the sheet closes and the page says the review went in.
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText(/^You recorded /)).toBeVisible();
  // A recorded link cannot be used again to change the answer's review.
  await page.reload();
  await expect(page.getByText(/^You recorded /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Review this answer" })).toHaveCount(0);
});
