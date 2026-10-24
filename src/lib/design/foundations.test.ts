import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withTokenTables } from "./foundations-doc";

describe("docs/ui/foundations.md", () => {
  it("carries globals.css's tokens as they are (run `npx tsx scripts/design-tokens.ts` after a token change)", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const doc = readFileSync(join(process.cwd(), "docs/ui/foundations.md"), "utf8");
    expect(withTokenTables(doc, css)).toBe(doc);
  });
});
