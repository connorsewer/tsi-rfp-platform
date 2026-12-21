import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APART_VIEWS, locate } from "@/lib/rfp/stages";
import { SEGMENT_LABELS } from "./nav";

const RFP_DIR = path.join(process.cwd(), "src/app/rfps/[rfp_id]");

/** The RFP's own pages, one per folder that holds a page.tsx right under /rfps/[id]/. */
const rfpPages = readdirSync(RFP_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(RFP_DIR, d.name, "page.tsx")))
  .map((d) => d.name);

describe("breadcrumb labels (X-40)", () => {
  it("names every RFP page: a stage view, or a page apart with its own label", () => {
    expect(rfpPages).toContain("start");
    const unnamed = rfpPages.filter((p) => {
      const { stage, sub } = locate([p]);
      return !(stage && sub) && !SEGMENT_LABELS[p];
    });
    expect(unnamed).toEqual([]);
  });

  it("names each page apart as the page names itself", () => {
    for (const view of APART_VIEWS) {
      expect(SEGMENT_LABELS[view.path]).toBe(view.label);
      const page = readFileSync(path.join(RFP_DIR, view.path, "page.tsx"), "utf8");
      expect(page).toContain(`title: "${view.label} · Signet"`);
    }
  });
});
