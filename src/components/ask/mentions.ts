/**
 * R5b: the "@" and "/" menus in Ask's composer, as plain text work. Pure, so the tests hold the
 * containment rules: a mention exists only because the person picked a name into their own words,
 * and only names still in the words are sent (S2d-3's `mentions: [{ person_id }]`).
 */

export interface Person {
  person_id: string;
  name: string;
}

/** What the menu is open for at the caret: "@" and the words typed after it, or "/" at the start of the message. */
export type Typing = { menu: "@" | "/"; query: string; from: number } | null;

/**
 * The "@" or "/" the caret sits after. "@" opens at the start of a word and runs to the caret, across
 * one space (a full name), never across a line or two spaces. "/" opens only as the message's first
 * character and runs to the caret with no space.
 */
export function typingAt(text: string, caret: number): Typing {
  const before = text.slice(0, caret);
  const slash = /^\/([^\s/]*)$/.exec(before);
  if (slash) return { menu: "/", query: slash[1], from: 0 };
  const at = /(^|\s)@([^\s@]*(?: [^\s@]+)?)$/.exec(before);
  if (!at || at[2].length > 60) return null;
  return { menu: "@", query: at[2], from: caret - at[2].length - 1 };
}

/** The people whose name matches what was typed after "@": each word typed starts a word of the name, ignoring case. */
export function peopleFor(roster: readonly Person[], query: string, limit = 8): Person[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return roster
    .filter((p) => {
      const parts = p.name.toLowerCase().split(/\s+/);
      return words.every((w) => parts.some((part) => part.startsWith(w)));
    })
    .slice(0, limit);
}

/** The words with "@query" at the caret replaced by "@Full Name ", and where the caret goes after it. */
export function insertName(text: string, typing: NonNullable<Typing>, caret: number, name: string): { text: string; caret: number } {
  const put = `@${name} `;
  const after = text.slice(caret).replace(/^ /, "");
  return { text: `${text.slice(0, typing.from)}${put}${after}`, caret: typing.from + put.length };
}

/** A mention as `POST /api/ask` takes it (S2d-3): the id only; the server resolves the name. */
export type Mention = { person_id: string };

/** The mentions to send: each picked person whose "@Full Name" is still in the words, once each, at most ten. */
export function mentionsIn(text: string, picked: readonly Person[]): Mention[] {
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  return picked
    .filter((p) => {
      const at = lower.indexOf(`@${p.name.toLowerCase()}`);
      const end = at + p.name.length + 1;
      if (at < 0 || /[\p{L}\p{N}]/u.test(lower[end] ?? "") || seen.has(p.person_id)) return false;
      seen.add(p.person_id);
      return true;
    })
    .slice(0, 10)
    .map((p) => ({ person_id: p.person_id }));
}
