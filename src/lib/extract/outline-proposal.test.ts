import { describe, expect, it } from "vitest";
import type { OutlineDeliverable, OutlineItem } from "./outline-read";
import { proposeOutline } from "./outline-proposal";

const item = (id: string, over: Partial<OutlineItem> = {}): OutlineItem => ({
  id,
  kind: "answer",
  words: id,
  print_words: false,
  parent: null,
  order: 0,
  covers: [],
  fixed_type: null,
  ...over,
});
const deliverable = (items: OutlineItem[], id = "D1"): OutlineDeliverable => ({ id, kind: "narrative_word", name: "Technical proposal", file: null, said_in: [], items });

// Tab A title page, then Tab F holding two answers.
const read = () => [
  deliverable([
    item("tabA", { kind: "fixed_part", fixed_type: "title_page", order: 1 }),
    item("tabF", { kind: "section", order: 6 }),
    item("a1", { parent: "tabF", order: 3, covers: ["r1", "r2"] }),
    item("a2", { parent: "tabF", order: 3, covers: ["r3"] }),
  ]),
  deliverable([item("secq", { kind: "grid", covers: ["r9"] })], "D2"),
];

describe("proposeOutline", () => {
  it("proposes the whole read when nothing is covered yet, siblings numbered from 0 in the read's order", () => {
    const p = proposeOutline(read(), new Set(), true);
    expect(p.deliverables.map((d) => d.id)).toEqual(["D1", "D2"]);
    expect(p.deliverables[0].items.map((i) => [i.id, i.order])).toEqual([["tabA", 0], ["tabF", 1], ["a1", 0], ["a2", 1]]);
    expect(p.kept_as_is).toBe(0);
  });

  it("on Read again proposes only answers for rows nothing covers, with the sections above them", () => {
    const p = proposeOutline(read(), new Set(["r1", "r2", "r9"]), false);
    expect(p.deliverables.map((d) => d.id)).toEqual(["D1"]);
    expect(p.deliverables[0].items.map((i) => i.id)).toEqual(["tabF", "a2"]);
    expect(p.deliverables[0].items[1].order).toBe(0);
    expect(p.kept_as_is).toBe(3);
  });

  it("on a first read keeps every item when a person already placed some rows", () => {
    const p = proposeOutline(read(), new Set(["r1", "r2", "r9"]), true);
    expect(p.deliverables.map((d) => d.items.map((i) => i.id))).toEqual([["tabA", "tabF", "a1", "a2"], ["secq"]]);
    expect(p.deliverables[0].items.find((i) => i.id === "a1")!.covers).toEqual([]);
  });

  it("takes covered rows off an answer that also has fresh ones", () => {
    const p = proposeOutline(read(), new Set(["r1"]), false);
    expect(p.deliverables[0].items.find((i) => i.id === "a1")!.covers).toEqual(["r2"]);
  });

  it("leaves out a repeated id and keeps its children under the first", () => {
    const d = deliverable([item("s", { kind: "section" }), item("s", { kind: "section", words: "again" }), item("a", { parent: "s", covers: ["r1"] })]);
    const p = proposeOutline([d], new Set(), true);
    expect(p.repeated).toBe(1);
    expect(p.deliverables[0].items.map((i) => [i.id, i.words, i.parent])).toEqual([["s", "s", null], ["a", "a", "s"]]);
  });
});

