/**
 * Writes docs/ui/foundations.md's token tables from src/app/globals.css (D-295).
 *   npx tsx scripts/design-tokens.ts
 * src/lib/design/foundations.test.ts fails while the doc is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTokenTables } from "../src/lib/design/foundations-doc";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const path = join(process.cwd(), "docs/ui/foundations.md");
const before = readFileSync(path, "utf8");
const after = withTokenTables(before, css);
writeFileSync(path, after);
console.log(after === before ? "foundations.md was current" : "foundations.md updated");
