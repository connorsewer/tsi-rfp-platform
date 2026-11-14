import { parseKeys } from "./chord";

/**
 * D-522. Shortcuts that only move, open, find or close: they write nothing, so a held act (D-100) keeps its Undo
 * through them. Every other shortcut may write, and a held act is written before it runs, so the two land in order.
 * A new shortcut that only moves goes on this list; one left off it is treated as one that writes, which is safe.
 */
const MOVES = new Set([
  "j", "k", "arrowdown", "arrowup", "arrowleft", "arrowright", "home", "end", "pagedown", "pageup",
  "/", "?", "shift+/", "escape", "f", "o", "h", "d", "e", "n", "w", "x", "shift+x", "enter",
  "mod+k", "mod+j", "mod+shift+j", "mod+\\", "mod+shift+d", "mod+z",
]);

/** True when every key of the spec ("j | arrowdown", "g t") only moves, opens, finds or closes. A "g …" sequence goes to a page. */
export function onlyMoves(spec: string): boolean {
  return spec
    .split("|")
    .map((s) => s.trim().toLowerCase())
    .every((s) => MOVES.has(s) || (parseKeys(s).length > 1 && s.startsWith("g ")));
}
