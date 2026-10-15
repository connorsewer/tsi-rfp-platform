import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { definitions } from "@/lib/actions/registry";
import { scanPageActs } from "@/lib/shell/action-scan";
import { ASK_ONLY_PAGES, onPage, PAGE_ACTS, pageActs } from "./act-pages";
import { actWay } from "./acts";

// D-214: a turn starts with the acts of the page the person is on. The map is held to the
// pages' own buttons, read from the source as the tests run, since production ships no source.

const SRC = join(process.cwd(), "src");
const actTools = new Set(definitions().filter((d) => actWay(d) && d.describe).map((d) => d.name));

describe("each page's acts", () => {
  it("are the acts its buttons take, following its imports to the action files", () => {
    const scanned = Object.entries(scanPageActs(SRC))
      .map(([route, defs]) => [route, defs.filter((d) => actTools.has(d))] as const)
      .filter(([, acts]) => acts.length);
    // A button added to a page fails here until its act is listed on that page in act-pages.ts.
    expect(PAGE_ACTS).toEqual(Object.fromEntries(scanned));
    // It reads every page and component in src: about 3 s alone, longer beside the other test files on a shared runner.
  }, 30_000);

  it("put every act Ask may take on a page, or say which pages an act no button takes belongs to", () => {
    const placed = new Set([...Object.values(PAGE_ACTS).flat(), ...Object.keys(ASK_ONLY_PAGES)]);
    expect([...actTools].filter((a) => !placed.has(a))).toEqual([]);
    for (const [act, routes] of Object.entries(ASK_ONLY_PAGES)) {
      expect(actTools.has(act), `${act} is an act tool`).toBe(true);
      expect(Object.values(PAGE_ACTS).flat(), `${act} is no button's`).not.toContain(act);
      for (const route of routes) expect(existsSync(join(SRC, "app", route, "page.tsx")), route).toBe(true);
    }
  });
});

describe("the scan of a page's buttons", () => {
  it("follows imports through components to the actions a page names, and only those", () => {
    const src = mkdtempSync(join(tmpdir(), "page-acts-"));
    const file = (rel: string, text: string) => {
      mkdirSync(dirname(join(src, rel)), { recursive: true });
      writeFileSync(join(src, rel), text);
    };
    file("app/x/actions.ts", '"use server";\nexport const addIt = serverAction("it_add", (i) => i);\nexport const dropIt = serverAction("it_drop", (i) => i);\nexport const keepIt = serverAction("it_keep", (i) => i);\n');
    // lib's import boundary reads this file's text, so the fixture spells its component path apart.
    const panel = ["@", "components", "panel"].join("/");
    file("app/x/page.tsx", `import Panel, { type P } from "${panel}";\nimport type { Thing } from "./actions";\nexport default function Page() { return Panel; }\n`);
    file("components/panel.tsx", 'import {\n  addIt,\n  type Other,\n} from "@/app/x/actions";\nexport { dropIt as drop } from "../app/x/actions";\nexport default addIt;\n');
    file("app/x/layout.tsx", 'import * as all from "./actions";\nexport default all;\n');
    file("app/layout.tsx", 'import { keepIt } from "./x/actions";\nexport default keepIt;\n');
    file("app/y/page.tsx", 'export default function Page() { return import("../x/actions"); }\n');
    expect(scanPageActs(src)).toEqual({ "/x": ["it_add", "it_drop"], "/x/**": ["it_add", "it_drop", "it_keep"], "/y": ["it_add", "it_drop", "it_keep"] });
  });
});

describe("the page a path is on", () => {
  it("matches a page by its route, its query aside, and a layout for the pages under it", () => {
    expect(onPage("/rfps/[rfp_id]/plan", "/rfps/R-1/plan?task=t-1")).toBe(true);
    expect(onPage("/rfps/[rfp_id]/plan", "/rfps/R-1/plan/x")).toBe(false);
    expect(onPage("/rfps/[rfp_id]/**", "/rfps/R-1")).toBe(true);
    expect(onPage("/rfps/[rfp_id]/**", "/rfps/R-1/drafting/document#s-5")).toBe(true);
    expect(onPage("/rfps/[rfp_id]/**", "/rfps")).toBe(false);
    expect(onPage("/today", "/today")).toBe(true);
  });

  it("gives the page's own acts, its RFP header's, and those Ask alone takes there", () => {
    const plan = pageActs("/rfps/R-1/plan");
    expect(plan).toContain("plan_add_task");
    expect(plan).toContain("rfp_assign_owner");
    expect(plan).not.toContain("section_mark_ready");
    expect(pageActs("/rfps/R-1/drafting?requirement=q-1")).toContain("answer_revise");
    expect(pageActs("/rfps")).not.toContain("chain_step_retry");
    expect([...pageActs("/insights")].sort()).toEqual(["insights_keep_table", "insights_remove_table"]);
  });
});
