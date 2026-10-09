import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { manual, pageList } from "./manual";
import { PAGES_HEADING, splitPages } from "./pages-section";
import { VIEWS } from "./views";

// D-184: the manual's page list is one section, cut from a stored step's key, so a new page doesn't move every replay.

const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "ask", correlation_id: "t" };
const NOW = new Date("2026-10-09T12:00:00Z");

describe("the manual's page list (D-184)", () => {
  it("cuts the page list, and only the page list, out of the manual", () => {
    const text = manual(openDb(":memory:"), neil, { now: NOW, acts: true, blocks: true });
    const split = splitPages(text)!;
    expect(split.pages).toBe(pageList());
    expect(split.core).toContain(`\n${PAGES_HEADING}\n⟨pages⟩\n\n# Today\n`);
    expect(split.core.replace("⟨pages⟩", split.pages)).toBe(text);
    for (const line of pageList().split("\n")) expect(split.core).not.toContain(line);
  });

  it("leaves the rest of the manual the same when a page is added", () => {
    const added = [...VIEWS, { ...VIEWS[0], route: "/settings/new-page", title: "A new page" }];
    const before = splitPages(manual(openDb(":memory:"), neil, { now: NOW }))!;
    const after = splitPages(manual(openDb(":memory:"), neil, { now: NOW, views: added }))!;
    expect(after.core).toBe(before.core);
    expect(after.pages).not.toBe(before.pages);
    expect(after.pages).toContain("- /settings/new-page: A new page");
  });

  it("finds nothing to cut in text with no page list", () => {
    expect(splitPages("Revise the answer to #34.")).toBeNull();
    expect(splitPages(`${PAGES_HEADING} is a heading only at the start of a line`)).toBeNull();
  });
});
