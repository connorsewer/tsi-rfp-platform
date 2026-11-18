import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-516: Lite is a lens. Only the files that draw the RFP bar, decide where an RFP opens, carry the
 * choice to the breadcrumb or keep the setting may read a person's Lite or Full choice. A page that read it would make
 * Lite a second app; this test fails first.
 */
const ALLOWED = new Set([
  "src/lib/shell/viewer-rfp-view.ts",
  "src/lib/rfp/rfp-view.ts",
  "src/lib/domain/schema.ts",
  "src/app/rfps/[rfp_id]/layout.tsx",
  "src/app/rfps/[rfp_id]/page.tsx",
  "src/lib/ask/views/rfp.ts",
  "src/app/settings/page.tsx",
  "src/app/settings/rfp-view-actions.ts",
  "src/lib/shell/prefs.ts",
  "src/lib/shell/state.ts",
  "src/app/layout.tsx",
  "src/app/api/shell/route.ts",
  "src/components/shell/breadcrumb.tsx",
  // Signet Lite Today: where a person lands each day, the one other place Lite changes (overnight plan item 7).
  "src/app/today/page.tsx",
]);

const READS = /\b(myRfpViewChoice|rfpViewOfPerson|rfp_view|rfpViewChoice|tsi_rfp_view|PREF_COOKIES\.rfpView)\b/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("the Lite lens (D-516)", () => {
  it("is read only where the RFP bar, the landing and the setting live", () => {
    const root = process.cwd();
    const readers = files(join(root, "src"))
      .filter((f) => READS.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f));
    expect(readers.filter((f) => !ALLOWED.has(f))).toEqual([]);
  });
});
