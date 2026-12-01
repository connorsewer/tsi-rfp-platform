import { expect, test } from "@playwright/test";

/**
 * The ghost next move: on Today, Ask's empty box offers the person's first act as a question, says it to a
 * screen reader with Tab, and Tab puts it in the box for them to send. The page, the hook, the route and the box
 * together: lib/ask/next-move.test.ts holds the rules, composer.test.ts what the box shows.
 */
test("Tab takes the ghost on Today into Ask's empty box, and nothing is sent", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/ask") sent.push(r.url());
  });
  await page.goto("/today?ask=new");
  const box = page.getByRole("complementary", { name: "Ask" }).getByRole("textbox");
  await expect(box).toHaveAccessibleDescription(/^Suggestion: .+\?, Tab to use it$/);
  const ghost = (await box.getAttribute("aria-describedby")) ?? "";
  const words = ((await page.locator(`[id="${ghost}"]`).textContent()) ?? "").replace(/^Suggestion: /, "").replace(/, Tab to use it$/, "");
  await box.focus();
  await page.keyboard.press("Tab");
  await expect(box).toHaveValue(words);
  await expect(box).toBeFocused();
  expect(sent).toEqual([]);
});
