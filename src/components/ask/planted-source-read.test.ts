import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Planted case for the test-hygiene guard: a single-file text match that the guard must refuse.
it("the composer has no red colour class", () => {
  expect(readFileSync("src/components/ask/composer.tsx", "utf8")).not.toContain("red-");
});
