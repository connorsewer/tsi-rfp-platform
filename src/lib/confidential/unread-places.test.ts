import { describe, expect, it } from "vitest";
import { sureRects, unreadPlaces } from "./unread-places.mjs";

const W = 200;
const H = 100;
/** A white page with `marks` painted in `rgb`. */
function page(marks: Array<{ x0: number; y0: number; x1: number; y1: number; rgb?: [number, number, number] }>) {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const m of marks)
    for (let y = m.y0; y < m.y1; y++)
      for (let x = m.x0; x < m.x1; x++) d.set([...(m.rgb ?? [0, 0, 0]), 255], (y * W + x) * 4);
  return d;
}
/** Something the size of a word: five letters 6px wide with gaps. */
const word = (x: number, y: number, rgb?: [number, number, number]) => Array.from({ length: 5 }, (_, i) => ({ x0: x + i * 9, y0: y, x1: x + i * 9 + 6, y1: y + 14, rgb }));
const at = { x0: 20, y0: 20, x1: 64, y1: 34 };

describe("unreadPlaces", () => {
  it("finds a word no one read, and not one a sure read covers", () => {
    const d = page(word(20, 20));
    expect(unreadPlaces(d, W, H, [], 80)).toHaveLength(1);
    expect(unreadPlaces(d, W, H, sureRects([{ text: "Cedar", conf: 91, bbox: at }], 60), 80)).toHaveLength(0);
  });
  it("leaves a word unread when the only read over it is unsure", () => {
    const d = page(word(20, 20));
    expect(unreadPlaces(d, W, H, sureRects([{ text: "C3d@r", conf: 20, bbox: at }], 60), 80)).toHaveLength(1);
  });
  it("leaves out rule lines and specks, and ink under a box", () => {
    expect(unreadPlaces(page([{ x0: 0, y0: 50, x1: 200, y1: 52 }, { x0: 100, y0: 0, x1: 102, y1: 100 }, { x0: 150, y0: 80, x1: 152, y1: 82 }]), W, H, [], 80)).toHaveLength(0);
    expect(unreadPlaces(page(word(20, 20)), W, H, [{ x0: 10, y0: 10, x1: 80, y1: 40 }], 80)).toHaveLength(0);
  });
  it("finds white writing on a dark band, by the band between its letters", () => {
    const band = { x0: 0, y0: 10, x1: 200, y1: 44, rgb: [20, 40, 90] as [number, number, number] };
    const d = page([band, ...word(20, 20, [255, 255, 255])]);
    expect(unreadPlaces(d, W, H, [], 80).length).toBeGreaterThan(0);
    expect(unreadPlaces(page([band]), W, H, [], 80)).toHaveLength(0);
  });
});
