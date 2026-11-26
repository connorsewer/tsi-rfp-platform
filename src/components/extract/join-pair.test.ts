import { describe, expect, it } from "vitest";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { joinName, joinPair } from "./requirements-view";

/** D-427: which pair the row's Join offers. Only the fields joinPair reads are set. */
const row = (id: string, kind: string, passages: string[], sent_section = false) => ({ id, kind, passages, sent_section }) as unknown as RequirementView;

describe("joinPair (D-427)", () => {
  const h = row("h", "heading", ["a"]);
  const q = row("q", "question", ["a"]);
  const n = row("n", "question", ["b"]);

  it("offers a cut heading the question below it", () => {
    expect(joinPair(h, null, q)).toEqual({ first: h, next: q, heading: true });
  });
  it("offers a cut question the heading above it before the row below", () => {
    expect(joinPair(q, h, n)).toEqual({ first: h, next: q, heading: true });
  });
  it("offers a plain question the row below it", () => {
    expect(joinPair(n, q, row("m", "question", ["c"]))).toMatchObject({ first: n, heading: false });
  });
  it("offers any row the row below it, of any kind, also a heading whose section went to an expert (D-569)", () => {
    const sent = row("h", "heading", ["a"], true);
    expect(joinPair(sent, null, q)).toEqual({ first: sent, next: q, heading: false });
    const x = row("x", "heading", ["z"]);
    expect(joinPair(x, null, q)).toEqual({ first: x, next: q, heading: false });
    expect(joinPair(n, null, x)).toEqual({ first: n, next: x, heading: false });
  });
  it("offers nothing on the last row", () => {
    expect(joinPair(n, q, null)).toBeNull();
  });
  it("offers a heading the heading below it, also when that one's section went to an expert (D-564)", () => {
    const x = row("x", "heading", ["z"]);
    const y = row("y", "heading", ["w"]);
    expect(joinPair(x, null, y)).toEqual({ first: x, next: y, heading: false });
    const sent = row("y", "heading", ["w"], true);
    expect(joinPair(x, null, sent)).toEqual({ first: x, next: sent, heading: false });
  });
});

describe("joinName (D-427)", () => {
  const h = row("h", "heading", ["a"]);
  const q = row("q", "question", ["a"]);
  it("names the act the same way from either row of a cut pair", () => {
    expect(joinName({ next: q, heading: true }, q)).toBe("Join with heading above…");
    expect(joinName({ next: q, heading: true }, h)).toBe("Join with question below…");
    expect(joinName({ next: q, heading: false }, h)).toBe("Join with next…");
  });
});
