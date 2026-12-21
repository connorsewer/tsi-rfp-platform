import { describe, expect, it } from "vitest";
import {
  decideWhatsNew,
  isScreenFile,
  newEntries,
  noneReason,
} from "./whats-new-check";

const OLD = `const LINES: WhatsNewLine[] = [
  { date: "2026-12-18", place: "Library", text: "Old line.", ...writers },
];`;
const WITH_NEW = `const LINES: WhatsNewLine[] = [
  { date: "2026-12-21", place: "RFPs", text: "New line.", ...writers },
  { date: "2026-12-18", place: "Library", text: "Old line.", ...writers },
];`;

describe("the What is new check (D-646)", () => {
  it("refuses a screen change that adds no line, and lets it through with one", () => {
    const files = ["src/app/(app)/rfps/page.tsx", "src/lib/rfp/a.ts"];
    const refused = decideWhatsNew({
      files,
      base: OLD,
      head: OLD,
      messages: [],
    });
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain("src/app/(app)/rfps/page.tsx");
    expect(refused.reason).toContain("Whats-new: none");
    expect(
      decideWhatsNew({ files, base: OLD, head: WITH_NEW, messages: [] }).ok,
    ).toBe(true);
  });

  it("asks nothing of a change that touches no screen file", () => {
    for (const files of [
      ["src/lib/rfp/a.ts", "docs/DECISIONS.md"],
      ["src/components/ui/table.test.tsx", "src/app/(app)/rfps/page.spec.ts"],
      ["src/app/api/mcp/route.ts"],
      [],
    ])
      expect(
        decideWhatsNew({ files, base: OLD, head: OLD, messages: [] }).ok,
      ).toBe(true);
  });

  it("takes a commit that says Whats-new: none with a reason, and refuses one with no reason", () => {
    const files = ["src/components/rfp/header.tsx"];
    const withReason = [
      "Rename a prop\n\nWhats-new: none, only a prop name changes\n",
    ];
    expect(
      decideWhatsNew({ files, base: OLD, head: OLD, messages: withReason }).ok,
    ).toBe(true);
    expect(
      decideWhatsNew({
        files,
        base: OLD,
        head: OLD,
        messages: ["x\n\nWhats-new: none\n"],
      }).ok,
    ).toBe(false);
  });

  it("does not count a line that only moved, such as after a union merge", () => {
    const moved = `const LINES: WhatsNewLine[] = [
    { date: "2026-12-18", place: "Library", text: "Old line.", ...writers },
];`;
    expect(newEntries(OLD, moved)).toEqual([]);
    expect(newEntries(OLD, WITH_NEW)).toHaveLength(1);
    expect(newEntries(null, WITH_NEW)).toHaveLength(2);
  });

  it("reads the reason from the trailer in any commit of the change", () => {
    expect(noneReason(["a", "b\n\nWhats-new: none: tests only"])).toBe(
      "tests only",
    );
    expect(noneReason(["whats-new: NONE layout code moved"])).toBe(
      "layout code moved",
    );
    expect(noneReason(["Whats-new: none"])).toBeNull();
    expect(noneReason(["Whats-new: added"])).toBeNull();
  });

  it("names screen files by folder", () => {
    expect(isScreenFile("src/app/(app)/content/page.tsx")).toBe(true);
    expect(isScreenFile("src/components/ui/button.tsx")).toBe(true);
    expect(isScreenFile("src/app/(app)/content/actions.ts")).toBe(true);
    expect(isScreenFile("src/app/api/health/route.ts")).toBe(false);
    expect(isScreenFile("src/components/ui/button.test.tsx")).toBe(false);
    expect(isScreenFile("src/lib/tour/whats-new.ts")).toBe(false);
  });
});
