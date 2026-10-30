import { describe, expect, it } from "vitest";
import { shown } from "./shown";

const rects = (n: number) => () => ({ length: n }) as DOMRectList;

describe("shown (D-332)", () => {
  it("uses checkVisibility where the browser has it", () => {
    expect(shown({ checkVisibility: () => false, getClientRects: rects(1) })).toBe(false);
    expect(shown({ checkVisibility: () => true, getClientRects: rects(0) })).toBe(true);
  });
  it("falls back to the element's boxes without it (Safari before 17.4)", () => {
    expect(shown({ getClientRects: rects(1) })).toBe(true);
    expect(shown({ getClientRects: rects(0) })).toBe(false);
  });
});
