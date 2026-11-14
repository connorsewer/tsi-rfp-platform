import { expect } from "@playwright/test";
import { flow } from "./flow";

/** D-428: the Library, searched with odd input. */

for (const words of ['"data security"', "100%", "a_b", "%", "_", "'; drop table", "שלום"]) {
  flow(`Library: search for ${words}`, `Searching the Library for ${words} breaks the page or finds every entry.`, async (page) => {
    await page.goto(`/content/search?q=${encodeURIComponent(words)}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("link", { name: "Entries with these words" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // A lone % or _ is a character to find, never "anything": it does not list the whole library.
    if (words === "%" || words === "_") await expect(page.getByText(/78 entries|of 78\b/)).toHaveCount(0);
  });
}
