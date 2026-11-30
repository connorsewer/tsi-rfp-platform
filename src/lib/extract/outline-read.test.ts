import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { OutlineReadOutputT } from "@/lib/ai-gateway/tasks/outline-reader";
import { mapBack, readOutline, shownPassage } from "./outline-read";

type Read = NonNullable<OutlineReadOutputT["result"]>;
type Item = Read["deliverables"][number]["items"][number];

const item = (over: Partial<Item>): Item => ({
  id: "i1",
  kind: "answer",
  words: "Response",
  print_words: false,
  parent: null,
  order: 0,
  covers: [],
  fixed_type: null,
  ...over,
});

const passageId = new Map([
  ["P1", "p-a"],
  ["P2", "p-b"],
]);
const fileName = new Map([["F1", "RFP.pdf"]]);

const readOf = (items: Item[], file: string | null = "F1", said_in: string[] = ["P1"], format: Read["deliverables"][number]["format"] = null): Read => ({
  deliverables: [{ id: "d1", kind: "narrative_word", name: "Technical proposal", file, said_in, format, items }],
});

describe("mapBack", () => {
  it("carries the format rule the RFP states, its passages mapped back (D-575)", () => {
    const rule = { font: " Arial ", min_size_pt: 12, line_spacing: null, margins_in: 1, all_text: false, unsure: true, said_in: ["P2", "P9"] };
    const { deliverables, refused } = mapBack(readOf([], "F1", ["P1"], rule), passageId, fileName);
    expect(deliverables[0].format).toEqual({ font: "Arial", min_size_pt: 12, line_spacing: null, margins_in: 1, all_text: false, unsure: true, said_in: ["p-b"] });
    expect(refused.ids).toBe(1);
    expect(mapBack(readOf([]), passageId, fileName).deliverables[0].format).toBeNull();
  });

  it("maps the model's ids back to the caller's, without repeats", () => {
    const { deliverables, refused } = mapBack(readOf([item({ covers: ["P1", " p2 ", "P1"] })]), passageId, fileName);
    expect(deliverables[0].file).toBe("RFP.pdf");
    expect(deliverables[0].said_in).toEqual(["p-a"]);
    expect(deliverables[0].items[0].covers).toEqual(["p-a", "p-b"]);
    expect(refused).toEqual({ ids: 0, parents: 0 });
  });

  it("refuses and counts a passage or file id it was not given", () => {
    const { deliverables, refused } = mapBack(readOf([item({ covers: ["P1", "P9"] })], "F7", ["P3"]), passageId, fileName);
    expect(deliverables[0].file).toBeNull();
    expect(deliverables[0].said_in).toEqual([]);
    expect(deliverables[0].items[0].covers).toEqual(["p-a"]);
    expect(refused.ids).toBe(3);
  });

  it("puts an item whose parent is unknown, or itself, at the top", () => {
    const { deliverables, refused } = mapBack(
      readOf([item({ id: "s", kind: "section" }), item({ id: "a", parent: "s" }), item({ id: "b", parent: "zz" }), item({ id: "c", parent: "c" })]),
      passageId,
      fileName,
    );
    expect(deliverables[0].items.map((i) => i.parent)).toEqual([null, "s", null, null]);
    expect(refused.parents).toBe(2);
  });

  it("breaks a parent loop by putting an item of it at the top", () => {
    const { deliverables, refused } = mapBack(
      readOf([item({ id: "a", parent: "b" }), item({ id: "b", parent: "a" }), item({ id: "c", parent: "a" })]),
      passageId,
      fileName,
    );
    expect(deliverables[0].items.map((i) => i.parent)).toEqual([null, "a", "a"]);
    expect(refused.parents).toBe(1);
  });

  it("keeps a fixed type only on a fixed part", () => {
    const { deliverables } = mapBack(
      readOf([item({ id: "t", kind: "fixed_part", fixed_type: "title_page" }), item({ id: "a", kind: "answer", fixed_type: "title_page" })]),
      passageId,
      fileName,
    );
    expect(deliverables[0].items.map((i) => i.fixed_type)).toEqual(["title_page", null]);
  });
});

describe("shownPassage", () => {
  it("shows a long passage's start and end only", () => {
    const text = "a".repeat(700) + "b".repeat(500) + "c".repeat(200);
    const shown = shownPassage("P1", "F1", 3, text);
    expect(shown.startsWith("<P1|F1 p.3> " + "a".repeat(700) + " … ")).toBe(true);
    expect(shown.endsWith("c".repeat(200))).toBe(true);
    expect(shown).not.toContain("b");
  });
});

describe("readOutline", () => {
  const pkg = { files: [{ name: "RFP.pdf", type: "pdf" }], passages: [{ id: "p-a", file: "RFP.pdf", page: 2, text: "Tab A Title Page" }] };
  const ctx = { rfp_id: null, correlation_id: "c1" };

  it("says not read, never throws, when the call fails", async () => {
    const gateway = { generate: async () => { throw new Error("cap reached"); } } as unknown as Pick<AiGateway, "generate">;
    expect(await readOutline(gateway, pkg, ctx)).toEqual({ status: "not_read", ai_run_id: null, why: "cap reached" });
  });

  it("shows the model short ids and returns the caller's", async () => {
    let shown = "";
    const gateway = {
      generate: async (_t: unknown, input: { passages: { text: string } }) => {
        shown = input.passages.text;
        return { ai_run_id: "run1", output: { status: "ok", result: readOf([item({ covers: ["P1"] })]) } };
      },
    } as unknown as Pick<AiGateway, "generate">;
    const r = await readOutline(gateway, pkg, ctx);
    expect(shown).toBe("<P1|F1 p.2> Tab A Title Page");
    expect(r.status).toBe("read");
    if (r.status === "read") expect(r.deliverables[0].items[0].covers).toEqual(["p-a"]);
  });
});
