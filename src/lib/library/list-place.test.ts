import { describe, expect, it } from "vitest";
import { filterRows, sortRows, type LibraryRow } from "./facets";
import { listPlace } from "./list-place";
import { groupsUnder, inViewOrder } from "./reading";

const row = (id: string, used: number, list: string | null): LibraryRow => ({
  id, title: `Q ${id}`, trust: "imported_unreviewed", lob: [], topic: [], used, lastUsed: null, lastReviewed: null, nextReview: null,
  owner: null, origin: "responsive_export", type: "short_answer", length: 10, shelf: "answers", summary: null, cleanup: list === "neil" ? ["no_answer"] : [], heavy: false, list,
});
const rows = [row("a", 30, "neil"), row("b", 20, "neil"), row("c", 25, null), row("d", 10, "neil")];
const now = new Date("2026-10-20T12:00:00Z");

describe("listPlace", () => {
  it("places the entry in its list in the Library's order, with the ones either side", () => {
    const p = listPlace(rows, "b", { list: "neil" }, now)!;
    expect(p).toMatchObject({ at: 1, total: 3, prev: { id: "a", at: 0 }, next: { id: "d", at: 2 } });
  });

  it("after a settle drops the entry, next is the one that took its place", () => {
    const settled = rows.map((r) => (r.id === "b" ? { ...r, list: null, cleanup: [] } : r));
    const p = listPlace(settled, "b", { list: "neil", at: 1 }, now)!;
    expect(p).toMatchObject({ at: null, total: 2, prev: { id: "a" }, next: { id: "d", at: 1 } });
  });

  it("the last one settled leaves no next", () => {
    const done = rows.map((r) => (r.id === "d" ? { ...r, list: null, cleanup: [] } : r));
    expect(listPlace(done, "d", { list: "neil", at: 2 }, now)).toMatchObject({ at: null, next: null, prev: { id: "b" } });
  });

  it("runs in the order the Library showed: the sort, and trust groups only where the reading list drew them", () => {
    const mixed = [
      { ...row("a", 30, "neil"), title: "Zebra" },
      { ...row("b", 20, "neil"), title: "Apple", trust: "review_needed" },
      { ...row("d", 10, "neil"), title: "Mango", trust: "approved_trusted" },
    ];
    for (const [sort, layoutGroups] of [["title", true], ["title", false], ["reviewed", true], ["used", false]] as const) {
      const grouped = layoutGroups && groupsUnder(sort, false);
      // The Library's own order for this list (library-view.tsx).
      const shown = inViewOrder(sortRows(filterRows(mixed, { list: ["neil"] }, now), sort), grouped).map((r) => r.id);
      const walked = shown.map((id) => listPlace(mixed, id, { list: "neil", sort, grouped }, now)!);
      expect(walked.map((p) => p.at)).toEqual([0, 1, 2]);
      expect(walked.map((p) => p.next?.id ?? null)).toEqual([...shown.slice(1), null]);
    }
  });

  it("puts a settled entry back where its sort places it, so another person's settle doesn't skip one", () => {
    const four = [row("a", 40, "neil"), row("b", 30, "neil"), row("c", 20, "neil"), row("d", 10, "neil")];
    // Opened b at 1; meanwhile someone settles a, then b is settled here.
    const now2 = four.map((r) => (r.id === "a" || r.id === "b" ? { ...r, list: null, cleanup: [] } : r));
    expect(listPlace(now2, "b", { list: "neil", at: 1 }, now)).toMatchObject({ at: null, total: 2, prev: null, next: { id: "c", at: 0 } });
  });

  it("after a review re-sorts the settled entry, Next is still the row that was after it", () => {
    // Least recently reviewed: the review that settles b dates it today, so it would sort last.
    const four = [row("a", 1, "neil"), row("b", 1, "neil"), row("c", 1, "neil"), row("d", 1, "neil")].map((r, i) => ({ ...r, lastReviewed: `2026-0${i + 1}-01T00:00:00Z` }));
    const opened = listPlace(four, "b", { list: "neil", sort: "reviewed" }, now)!;
    expect(opened).toMatchObject({ at: 1, next: { id: "c", after: "d" } });
    const reviewed = four.map((r) => (r.id === "b" ? { ...r, list: null, cleanup: [], lastReviewed: now.toISOString() } : r));
    expect(listPlace(reviewed, "b", { list: "neil", sort: "reviewed", at: 1, next: "c" }, now)).toMatchObject({ at: null, total: 3, prev: { id: "a" }, next: { id: "c", at: 1 } });
  });

  it("knows no list it doesn't have", () => {
    expect(listPlace(rows, "b", { list: "bob" }, now)).toBeNull();
    expect(listPlace(rows, "b", { list: null }, now)).toBeNull();
  });
});
