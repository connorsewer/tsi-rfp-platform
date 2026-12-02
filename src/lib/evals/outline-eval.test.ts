import { describe, expect, it } from "vitest";
import {
  checkCase,
  labelsAsRead,
  loadOutlineCases,
  runOutlineEval,
  wordsMatch,
  type OutlineCase,
  type OutlineRead,
} from "./outline-eval";

const cases = loadOutlineCases();
const tabs = cases.find((c) => c.slug === "tabs-format-section")!;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const scoreOf = (c: OutlineCase, read: OutlineRead) =>
  runOutlineEval([c], () => read);
const tech = (r: OutlineRead) => r.deliverables.find((d) => d.id === "tech")!;

describe("outline eval cases", () => {
  it("load, with every id they name real", () => {
    expect(cases.map((c) => c.slug)).toEqual([
      "tabs-format-section",
      "form-not-in-files",
      "format-choice-and-forms",
    ]);
  });

  it("refuse a cover that is not a passage", () => {
    const bad = clone(tabs);
    bad.expect.deliverables[0].items[3].covers = ["p99"];
    expect(() => checkCase(bad)).toThrow(/covers p99, which is not a passage/);
  });

  it("refuse a parent that is not an earlier item", () => {
    const bad = clone(tabs);
    bad.expect.deliverables[0].items[5].parent = "tabG";
    expect(() => checkCase(bad)).toThrow(/parent tabG/);
  });
});

describe("wordsMatch", () => {
  it("needs every match word, as whole words, case and punctuation aside", () => {
    expect(
      wordsMatch("TAB E — Minimum Qualifications", [
        "Tab E",
        "minimum qualifications",
      ]),
    ).toBe(true);
    expect(wordsMatch("Tab EF Minimum Qualifications", ["Tab E"])).toBe(false);
    expect(wordsMatch("2.3.12 Account Placement and Recall", ["2.3.12"])).toBe(
      true,
    );
    expect(wordsMatch("2.3.121 Other", ["2.3.12"])).toBe(false);
  });
});

describe("runOutlineEval", () => {
  it("scores the labels themselves as 1 on every ratio", () => {
    const s = runOutlineEval(cases, labelsAsRead);
    expect(s.misses).toEqual([]);
    for (const [k, v] of Object.entries(s))
      if (v && typeof v === "object" && "value" in v)
        expect([k, v.value]).toEqual([k, v.of ? 1 : null]);
    expect(s.item_recall.of).toBe(16);
  });

  it("lists a case with no read and scores nothing for it", () => {
    const s = runOutlineEval(cases, () => null);
    expect(s.not_read).toEqual([
      "tabs-format-section",
      "form-not-in-files",
      "format-choice-and-forms",
    ]);
    expect(s.item_recall.value).toBeNull();
  });

  it("counts Tab E read in the RFP's own order, before Tab A, as out of order", () => {
    const r = labelsAsRead(tabs);
    tech(r).items.find((i) => i.id === "tabE")!.order = -1;
    const s = scoreOf(tabs, r);
    expect(s.item_order.hit).toBe(s.item_order.of - 3); // now before tabA, tabB and tabD
    expect(s.misses).toContain("tabs-format-section: tabE comes before tabA");
  });

  it("counts Tab C kept after the addendum deleted it against precision, and a missing Tab G against recall", () => {
    const r = labelsAsRead(tabs);
    const t = tech(r);
    t.items = t.items.filter((i) => i.id !== "tabG");
    t.items.push({
      id: "tabC",
      kind: "fixed_part",
      words: "Tab C Table of Contents",
      print_words: false,
      parent: null,
      order: 2.5,
      covers: [],
      fixed_type: "other",
    });
    const s = scoreOf(tabs, r);
    expect(s.item_recall.hit).toBe(s.item_recall.of - 1);
    expect(s.item_precision.hit).toBe(s.item_precision.of - 1);
    expect(s.misses).toContain(
      'tabs-format-section tech: no item "Tab G Subcontractor"',
    );
  });

  it("scores covers over an item and the answers under it, so a deeper answer still counts", () => {
    const r = labelsAsRead(tabs);
    const t = tech(r);
    const s2312 = t.items.find((i) => i.id === "s2312")!;
    s2312.covers = [];
    t.items.push({
      id: "ans",
      kind: "answer",
      words: "Response",
      print_words: false,
      parent: "s2312",
      order: 0,
      covers: ["p9", "p10", "p11", "p12", "p13"],
      fixed_type: null,
    });
    const s = scoreOf(tabs, r);
    expect(s.covers_recall.value).toBe(1);
    expect(s.covers_precision.value).toBe(1);
  });

  it("counts a 2.3.12 answer that misses the shall paragraphs against covers recall", () => {
    const r = labelsAsRead(tabs);
    tech(r).items.find((i) => i.id === "s2312")!.covers = ["p12", "p13"];
    const s = scoreOf(tabs, r);
    expect(s.covers_recall.of - s.covers_recall.hit).toBe(3);
    expect(s.covers_precision.value).toBe(1);
  });

  it("checks print words on the answers under a section where the RFP says not to repeat the requirements", () => {
    const r = labelsAsRead(tabs);
    const t = tech(r);
    t.items.find((i) => i.id === "s2313")!.kind = "section";
    t.items.push({
      id: "a",
      kind: "answer",
      words: "Reporting response",
      print_words: true,
      parent: "s2313",
      order: 0,
      covers: ["p15", "p16"],
      fixed_type: null,
    });
    const s = scoreOf(tabs, r);
    expect(s.print_words.hit).toBe(s.print_words.of - 1);
    expect(s.misses).toContain(
      "tabs-format-section s2313: print words true, expected false",
    );
  });

  it("checks the deliverable's kind and file, so a form the package lacks must say no file", () => {
    const form = cases.find((c) => c.slug === "form-not-in-files")!;
    const r = labelsAsRead(form);
    r.deliverables[0].file = "RFP 2026-118 Customer Payment Recovery.pdf";
    r.deliverables[0].kind = "narrative_word";
    const s = scoreOf(form, r);
    expect(s.deliverable_file.hit).toBe(s.deliverable_file.of - 1);
    expect(s.deliverable_kind.hit).toBe(s.deliverable_kind.of - 1);
  });

  it("keeps the same denominators when a whole deliverable is missed", () => {
    const full = scoreOf(tabs, labelsAsRead(tabs));
    const r = labelsAsRead(tabs);
    r.deliverables = r.deliverables.filter((d) => d.id !== "sec");
    const s = scoreOf(tabs, r);
    expect(s.deliverable_recall.hit).toBe(s.deliverable_recall.of - 1);
    expect(s.item_recall.of).toBe(full.item_recall.of);
    expect(s.item_recall.hit).toBe(full.item_recall.hit - 1);
    expect(s.covers_recall.of).toBe(full.covers_recall.of);
    expect(s.covers_recall.hit).toBe(full.covers_recall.hit - 4); // p24 and p25, once for the deliverable and once for its items
  });

  it("does not let one read item match two labels", () => {
    const r = labelsAsRead(tabs);
    const t = tech(r);
    t.items = t.items.filter((i) => i.id !== "tabB");
    t.items.find((i) => i.id === "tabA")!.words =
      "Tab A Title Page Tab B Confidentiality";
    const s = scoreOf(tabs, r);
    expect(s.item_recall.hit).toBe(s.item_recall.of - 1);
  });

  it("refuses a read that is not the agreed shape", () => {
    expect(() =>
      runOutlineEval(
        [tabs],
        () => ({ deliverables: [{ id: "x" }] }) as unknown as OutlineRead,
      ),
    ).toThrow();
  });
});
