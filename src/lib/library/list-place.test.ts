import { describe, expect, it } from "vitest";
import type { LibraryRow } from "./facets";
import { listPlace } from "./list-place";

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

  it("knows no list it doesn't have", () => {
    expect(listPlace(rows, "b", { list: "bob" }, now)).toBeNull();
    expect(listPlace(rows, "b", { list: null }, now)).toBeNull();
  });
});
