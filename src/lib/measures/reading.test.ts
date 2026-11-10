import { describe, expect, it } from "vitest";
import { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";
import { eventFamily, FAMILY_OF, minutesByFamily } from "./reading";

describe("D-450 PR 1b: where the time in Signet went", () => {
  it("puts each event type in its family by the part before the first dot", () => {
    expect(eventFamily("requirement.edited")).toBe("list");
    expect(eventFamily("requirements.confirmed")).toBe("list");
    expect(eventFamily("requirement_gate.answered")).toBe("gates");
    expect(eventFamily("extraction.run_started")).toBe("extraction");
    expect(eventFamily("package_item.captured")).toBe("package");
    expect(eventFamily("response_item.approved")).toBe("writing");
    expect(eventFamily("sme_question.sent")).toBe("writing");
    expect(eventFamily("rfp.stage_changed")).toBe("other");
    expect(eventFamily("constructor.x")).toBe("other");
    expect(eventFamily("requirement")).toBe("list");
  });

  it("names a family for every event-type prefix, so none falls to other unseen", () => {
    const prefixes = new Set(WORKFLOW_EVENT_TYPES.map((t) => t.slice(0, t.indexOf("."))));
    const unnamed = [...prefixes].filter((p) => !Object.hasOwn(FAMILY_OF, p));
    expect(unnamed).toEqual([]);
    // And no family is named for a prefix that no longer exists.
    expect(Object.keys(FAMILY_OF).filter((p) => !prefixes.has(p as never))).toEqual([]);
  });

  it("counts a window once, toward the family of most of its acts, and a tie toward its first act", () => {
    const at = (m: number, s = 0) => new Date(Date.UTC(2026, 9, 27, 19, m, s)).toISOString();
    const minutes = minutesByFamily(
      [
        // Window 1: one list fix, then two answer edits. Writing wins.
        { type: "requirement.edited", at: at(0), actor: "nikki" },
        { type: "response_item.edited", at: at(1), actor: "nikki" },
        { type: "response_item.edited", at: at(2), actor: "nikki" },
        // Window 2: one of each. The first act decides: list.
        { type: "requirement.removed", at: at(5), actor: "nikki" },
        { type: "comment.added", at: at(6), actor: "nikki" },
        // The same window by another person is that person's own window.
        { type: "package_item.captured", at: at(5, 30), actor: "neil" },
      ],
      5,
    );
    expect(minutes).toEqual({ list: 5, gates: 0, extraction: 0, package: 5, writing: 5, other: 0 });
  });
});
