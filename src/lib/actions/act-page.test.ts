import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VIEWS } from "@/lib/ask/views";
import { ACT_PAGE, actPageName, actPagePath } from "./act-page";

/**
 * D-189 (S2f-2). Where a person takes an act Ask doesn't run, as the manual names it and as an
 * agent's request opens it. The table lives under lib/actions so lib/agent never imports Ask's
 * manual; the manual re-exports it, and its own test still holds every listed act to a real page.
 */
describe("an act's page", () => {
  it("is named as Ask's view of that page names it", () => {
    const title = new Map(VIEWS.map((v) => [v.route, v.title] as const));
    for (const [act, route] of Object.entries(ACT_PAGE)) expect(actPageName(act), act).toBe(title.get(route));
  });

  it("fills in the RFP, and has no page without one", () => {
    expect(actPagePath("go_no_go_unlink", "rfp-1")).toBe("/rfps/rfp-1/decision/summary");
    expect(actPagePath("go_no_go_unlink", null)).toBeNull();
    expect(actPagePath("fact_confirm", null)).toBe("/content/facts");
    expect(actPagePath("owner_assign", "rfp-1")).toBeNull();
  });

  it("fills a library entry's page from the act's input", () => {
    expect(actPagePath("library_entry_edit_approve", { content_item_id: "ci-1" })).toBe("/content/ci-1");
    expect(actPagePath("library_entry_edit_approve", "rfp-1")).toBeNull();
  });

  it("keeps lib/actions from importing Ask, beyond its two leaves", () => {
    const dir = join(process.cwd(), "src", "lib", "actions");
    const asks = readdirSync(dir)
      .filter((name) => /\.ts$/.test(name) && !name.endsWith(".test.ts"))
      .flatMap((name) => [...readFileSync(join(dir, name), "utf8").matchAll(/from\s+["'](@\/lib\/ask\/[^"']+|\.\.\/ask\/[^"']+)["']/g)].map((m) => `${name}: ${m[1]}`));
    // The switch and the labels for outside words import nothing back; the manual and the views would.
    expect(asks.every((a) => /@\/lib\/ask\/(flag|untrusted)$/.test(a.split(": ")[1])), asks.join("\n")).toBe(true);
    expect(readFileSync(join(dir, "act-page.ts"), "utf8")).not.toMatch(/^import /m);
  });
});
