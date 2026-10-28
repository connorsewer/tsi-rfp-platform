/**
 * D-100 and docs/ui/interaction.md. The one keymap's grammar: a binding names its keys as a
 * Mac user reads them in plain words ("j", "mod+enter", "shift+/", "g t"), and one matcher
 * reads every keydown against them. No DOM here, so the rules are unit-tested.
 */

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface Chord {
  key: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

const NAMES: Record<string, string> = {
  enter: "enter",
  return: "enter",
  esc: "escape",
  escape: "escape",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  space: " ",
  slash: "/",
};

/** Keys that are typed with Shift on most layouts: their Shift is part of the character, not a modifier. */
const SHIFTED = new Set(["?", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "_", "+", "{", "}", "|", ":", '"', "<", ">", "~"]);

/** "mod+shift+d" → one chord. "mod" is ⌘ on a Mac and Ctrl elsewhere. */
export function parseChord(text: string): Chord {
  const parts = text.split("+").map((p) => p.trim().toLowerCase());
  // "shift++" or a bare "+": the last part is the key even when it is "+".
  let key = parts.pop() ?? "";
  if (key === "" && text.endsWith("+")) key = "+";
  const has = (m: string) => parts.includes(m);
  return { key: NAMES[key] ?? key, mod: has("mod") || has("cmd") || has("ctrl"), shift: has("shift"), alt: has("alt") || has("option") };
}

/** A sequence is chords separated by spaces: "g t" is G, then T within the sequence window. */
export function parseKeys(text: string): Chord[] {
  return text.trim().split(/\s+/).map(parseChord);
}

function eventKey(e: KeyLike): string {
  return e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
}

export function matches(e: KeyLike, chord: Chord): boolean {
  if (eventKey(e) !== chord.key) return false;
  if ((e.metaKey || e.ctrlKey) !== chord.mod) return false;
  if (e.altKey !== chord.alt) return false;
  // "?" arrives with Shift held; a binding for "?" means the character, so Shift is not asked of it.
  if (SHIFTED.has(chord.key)) return true;
  return e.shiftKey === chord.shift;
}

/**
 * True for a binding that starts with one character key and no ⌘, Ctrl or Option ("j", "?", "g t", "1").
 * These are what the single-key switch on the `?` sheet turns off (WCAG 2.1.4); Enter, Esc and the arrows stay.
 */
export function isSingleKey(keys: string): boolean {
  const first = parseKeys(keys)[0];
  return !!first && !first.mod && !first.alt && first.key.length === 1;
}

/** True for a key the page may use while the cursor is in a text field: a ⌘ or Ctrl chord, or Esc. */
export function worksWhileTyping(chord: Chord): boolean {
  return chord.mod || chord.key === "escape";
}

const GLYPH: Record<string, string> = {
  enter: "↵",
  escape: "Esc",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  " ": "Space",
};

/** How the shortcuts sheet and a KbdHint print a binding, as a Mac user reads it ("⌘↵", "G then T"). KbdHint swaps ⌘ for Ctrl elsewhere. */
export function displayKeys(text: string): string {
  return parseKeys(text)
    .map((c) => `${c.mod ? "⌘" : ""}${c.alt ? "⌥" : ""}${c.shift && !SHIFTED.has(c.key) ? "⇧" : ""}${GLYPH[c.key] ?? c.key.toUpperCase()}`)
    .join(" then ");
}
