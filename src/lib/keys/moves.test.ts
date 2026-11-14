import { describe, expect, it } from "vitest";
import { onlyMoves } from "./moves";

describe("onlyMoves (D-522)", () => {
  it("keeps a held act's Undo through moves, opens and finds", () => {
    for (const k of ["j", "k", "j | arrowdown", "/", "escape", "g c", "mod+k", "enter", "e"]) expect(onlyMoves(k), k).toBe(true);
  });
  it("treats every other shortcut as one that may write", () => {
    for (const k of ["mod+enter", "u", "s", "t", "a", "c", "r", "p", "j | a"]) expect(onlyMoves(k), k).toBe(false);
  });
});
