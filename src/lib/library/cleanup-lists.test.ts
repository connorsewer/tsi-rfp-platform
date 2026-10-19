import { describe, expect, it } from "vitest";
import { CLEANUP_FLAGS } from "./cleanup";
import { CLEANUP_LISTS, cleanupListOf } from "./cleanup-lists";
import { facetCounts, filterRows, parseLibraryParams, type LibraryRow } from "./facets";

const NOW = new Date("2026-10-19T12:00:00Z");

const row = (id: string, cleanup: string[], trust = "imported_unreviewed"): LibraryRow => ({
  id,
  title: id,
  trust,
  lob: [],
  topic: [],
  used: 1,
  lastUsed: null,
  lastReviewed: null,
  nextReview: null,
  owner: null,
  origin: "responsive_export",
  type: "atomic_answer",
  length: 10,
  shelf: "answers",
  summary: null,
  cleanup,
  heavy: false,
});

describe("cleanup lists", () => {
  it("puts an entry on the first list that holds any of its flags, so it is on exactly one", () => {
    expect(cleanupListOf(["one_client"])).toBe("joanna");
    expect(cleanupListOf(["variant"])).toBe("neil");
    // Joanna's flags outrank Neil's.
    expect(cleanupListOf(["out_of_date", "facts"])).toBe("joanna");
    expect(cleanupListOf(["never_used", "not_in_export"])).toBeNull();
    expect(cleanupListOf([])).toBeNull();
  });

  it("gives each flag to at most one list, from the flags the cleanup pass sets", () => {
    const flags = CLEANUP_LISTS.flatMap((l) => l.flags);
    expect(new Set(flags).size).toBe(flags.length);
    for (const f of flags) expect(CLEANUP_FLAGS).toContain(f);
  });

  it("filters and counts as a facet, folded copies included on the list that works them", () => {
    const rows = [
      row("a", ["one_client"]),
      row("b", ["facts", "variant"]),
      row("c", ["variant"]),
      row("d", ["folded"]),
      row("e", ["never_used"]),
      row("f", ["conflict"], "archived"),
    ];
    expect(filterRows(rows, parseLibraryParams({ list: "joanna" }).filters, NOW).map((r) => r.id)).toEqual(["a", "b"]);
    expect(filterRows(rows, { list: ["neil"] }, NOW).map((r) => r.id)).toEqual(["c", "d"]);
    // Retired entries stay out, as everywhere in the list.
    expect(facetCounts(rows, {}, NOW).list).toEqual([
      { value: "joanna", count: 2 },
      { value: "neil", count: 2 },
    ]);
    // The counts follow the other filters.
    expect(facetCounts(rows, { cleanup: ["variant"] }, NOW).list).toEqual([
      { value: "joanna", count: 1 },
      { value: "neil", count: 1 },
    ]);
  });
});
