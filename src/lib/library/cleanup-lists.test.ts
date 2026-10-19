import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { CLEANUP_FLAGS } from "./cleanup";
import { CLEANUP_LISTS, cleanupListOf, cleanupListWords } from "./cleanup-lists";
import { facetCounts, filterRows, parseLibraryParams, type LibraryRow } from "./facets";
import { loadLibraryRows } from "./load";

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
  list: cleanupListOf(cleanup),
});

describe("cleanup lists", () => {
  it("puts an entry on the first list that holds any of its flags, so it is on exactly one", () => {
    expect(cleanupListOf(["one_client"])).toBe("joanna");
    expect(cleanupListOf(["variant"])).toBe("neil");
    // Joanna's flags outrank Neil's.
    expect(cleanupListOf(["out_of_date", "facts"])).toBe("joanna");
    expect(cleanupListOf(["never_used", "not_in_export"])).toBeNull();
    expect(cleanupListOf([])).toBeNull();
    expect(cleanupListWords(["joanna"])).toBe("Joanna's cleanup list");
    expect(cleanupListWords(["joanna", "neil"])).toBe("2 cleanup lists");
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
    // A folded copy on Joanna's list stays hidden there, so her count leaves it out too.
    const withFold = [...rows, row("g", ["folded", "one_client"])];
    expect(filterRows(withFold, { list: ["joanna"] }, NOW).map((r) => r.id)).toEqual(["a", "b"]);
    expect(facetCounts(withFold, {}, NOW).list).toEqual([
      { value: "joanna", count: 2 },
      { value: "neil", count: 2 },
    ]);
    // The counts follow the other filters.
    expect(facetCounts(rows, { cleanup: ["variant"] }, NOW).list).toEqual([
      { value: "joanna", count: 1 },
      { value: "neil", count: 1 },
    ]);
  });

  it("takes an entry off the list once a person's word settles its flag, though the flag stays", () => {
    const db = openDb(":memory:");
    const base = { content_type: "atomic_answer" as const, content_text_or_reference: "Body text", origin: "responsive_export", usage_count: 3 };
    db.insert(S.content_items)
      .values([
        { ...base, title: "Read as one client", content_hash: "1", metadata: { enrichment: { client_specific: true, content_hash: "1" } } },
        { ...base, title: "Marked one client", content_hash: "2", metadata: { one_client: { value: true, by: "joanna.budish", at: "2026-10-19T00:00:00Z" } } },
        { ...base, title: "Version", content_hash: "3", metadata: { family: { probability: 0.9, main_id: "main" } } },
        { ...base, title: "Version kept apart", content_hash: "4", metadata: { family: { probability: 0.9, main_id: "main" }, refine_keep_separate: ["main"] } },
      ])
      .run();
    const rows = loadLibraryRows(db);
    const by = (t: string) => rows.find((r) => r.title === t)!;
    expect(by("Read as one client").list).toBe("joanna");
    expect(by("Marked one client")).toMatchObject({ cleanup: ["one_client"], list: null });
    expect(by("Version").list).toBe("neil");
    expect(by("Version kept apart")).toMatchObject({ cleanup: ["variant"], list: null });
  });
});
