import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { headingLevels, headingPaths, type OutlineRow } from "./outline";

/**
 * Properties of the one outline walk every export reads. The stored heading levels come from a model's
 * read and are often wrong; what the RFP wrote (its numbers, its "Tab C" marks) must still decide the nesting.
 */

interface Section {
  /** Parts of the RFP's number: [2, 3] is "2.3". */
  number: number[];
  questions: number;
  children: Section[];
  /** A numbered list ("1.", "2.") the RFP put at the end of this section, read as headings. */
  list: number;
}

type Unnumbered = Omit<Section, "number" | "children"> & { children: Unnumbered[] };

const section = (depth: number, lists: boolean): fc.Arbitrary<Unnumbered> =>
  fc.record({
    questions: fc.integer({ min: 0, max: 2 }),
    list: lists ? fc.oneof({ weight: 2, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 4 }) }) : fc.constant(0),
    children: depth >= 4 ? fc.constant([]) : fc.array(section(depth + 1, lists), { maxLength: depth === 1 ? 3 : 2 }),
  });

function numbered(s: Unnumbered, number: number[]): Section {
  return { ...s, number, children: s.children.map((c, i) => numbered(c, [...number, i + 1])) };
}

/**
 * A numbered outline, and the level the read stored for each depth. `collapsed`: a depth may read at the
 * same level as the one above it ("3" and "3.1" both at 4), never higher. Otherwise each depth reads one
 * deeper, starting anywhere.
 */
const outline = ({ collapsed, lists }: { collapsed: boolean; lists: boolean }) => {
  const step = collapsed ? fc.integer({ min: 0, max: 1 }) : fc.constant(1);
  return fc.record({
    // Most RFPs start at 1; some start deeper ("Section 2" of a larger document).
    first: fc.integer({ min: 1, max: 12 }),
    top: fc.array(section(1, lists), { minLength: 1, maxLength: 4 }),
    levelSteps: fc.tuple(fc.integer({ min: 1, max: collapsed ? 4 : 1 }), step, step, step),
    /** How far below its section's level a list reads: beside it or one deeper. */
    listDrop: fc.integer({ min: 0, max: 1 }),
  });
};

type Outline = ReturnType<typeof outline> extends fc.Arbitrary<infer T> ? T : never;

interface Built {
  rows: OutlineRow[];
  /** For each question in a numbered section (not in a list), the headings it sits under. */
  expected: Map<string, string[]>;
  /** Numbered headings that share a parent, to print at one level. */
  siblings: string[][];
}

function build({ first, top, levelSteps, listDrop }: Outline): Built {
  const levelAt = (depth: number) => Math.min(levelSteps.slice(0, depth).reduce((a, b) => a + b, 0), 4);
  const rows: OutlineRow[] = [];
  const expected = new Map<string, string[]>();
  const siblings: string[][] = [];
  let n = 0;
  const visit = (s: Section, chain: string[]) => {
    const id = `h${s.number.join("_")}`;
    const here = [...chain, id];
    rows.push({ requirement_id: id, kind: "heading", heading_level: levelAt(s.number.length), requirement_text: `Heading ${++n}`, source_label: s.number.join(".") });
    for (let q = 0; q < s.questions; q++) {
      const qid = `q${++n}`;
      rows.push({ requirement_id: qid, kind: "question", heading_level: null, requirement_text: qid });
      expected.set(qid, here);
    }
    siblings.push(s.children.map((c) => `h${c.number.join("_")}`));
    for (const c of s.children) visit(c, here);
    // A list may reach or pass the outline's next top number; "3." itself may read either way, but the real "3" after it holds its own.
    for (let i = 1; i <= s.list; i++) {
      rows.push({ requirement_id: `l${++n}`, kind: "heading", heading_level: Math.min(levelAt(s.number.length) + listDrop, 4), requirement_text: `Item ${n}`, source_label: `${i}.` });
      rows.push({ requirement_id: `lq${++n}`, kind: "question", heading_level: null, requirement_text: `lq${n}` });
    }
  };
  const tops = top.map((s, i) => numbered(s, [first + i]));
  siblings.push(tops.map((t) => `h${t.number.join("_")}`));
  for (const t of tops) visit(t, []);
  return { rows, expected, siblings: siblings.filter((s) => s.length > 1) };
}

/** Levels that merge, lists at the end of a section, and both at once (D-608). */
const SHAPES = [
  { name: "levels that merge", collapsed: true, lists: false },
  { name: "a numbered list ending a section", collapsed: false, lists: true },
  { name: "levels that merge and lists", collapsed: true, lists: true },
] as const;

describe.each(SHAPES)("outline walk with $name: what the RFP numbered decides the nesting", (shape) => {
  it("puts every question in a numbered section under exactly that section's numbered headings", () => {
    fc.assert(
      fc.property(outline(shape), (o) => {
        const { rows, expected } = build(o);
        const paths = headingPaths(rows);
        for (const [qid, chain] of expected) expect(paths.get(qid)!.map((h) => h.requirement_id), qid).toEqual(chain);
      }),
      { numRuns: 300 },
    );
  });

  it("prints numbered siblings at one level, and each heading deeper than the one that holds it", () => {
    fc.assert(
      fc.property(outline(shape), (o) => {
        const { rows, siblings } = build(o);
        const levels = headingLevels(rows);
        for (const run of siblings) expect(new Set(run.map((id) => levels.get(id))).size, run.join(" ")).toBe(1);
        const paths = headingPaths(rows);
        for (const r of rows) {
          const path = paths.get(r.requirement_id)!;
          if (r.kind !== "heading" || path.length < 2) continue;
          const parent = path.at(-2)!;
          const [mine, theirs] = [levels.get(r.requirement_id)!, levels.get(parent.requirement_id)!];
          expect(mine === 5 || mine > theirs, `${r.requirement_id} under ${parent.requirement_id}`).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
});

const MARKS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

describe("outline walk: a run of marked headings (Tab A, Tab B …) are siblings", () => {
  it("keeps every heading in the run at the top with one level, whatever is stored and whether a heading has anything under it", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("Tab", "Section", "Attachment", "Exhibit", "Part"),
        fc.array(fc.record({ level: fc.integer({ min: 1, max: 4 }), questions: fc.integer({ min: 0, max: 2 }) }), { minLength: 2, maxLength: 12 }),
        (word, run) => {
          const rows: OutlineRow[] = [];
          run.forEach(({ level, questions }, i) => {
            rows.push({ requirement_id: `t${i}`, kind: "heading", heading_level: level, requirement_text: `${word} ${MARKS[i]} – Part ${i}`, source_label: null });
            for (let q = 0; q < questions; q++) rows.push({ requirement_id: `t${i}q${q}`, kind: "question", heading_level: null, requirement_text: "q" });
          });
          const paths = headingPaths(rows);
          const levels = headingLevels(rows);
          for (let i = 0; i < run.length; i++) expect(paths.get(`t${i}`)!.map((h) => h.requirement_id), `t${i}`).toEqual([`t${i}`]);
          expect(new Set(run.map((_, i) => levels.get(`t${i}`))).size).toBe(1);
        },
      ),
      { numRuns: 300 },
    );
  });
});
