import { describe, expect, it } from "vitest";
import { displayKeys, isSingleKey, matches, parseChord, type Chord } from "./chord";
import { candidates, type BindingSpec, type Node } from "./resolve";

const key = (k: string, m: Partial<{ meta: boolean; shift: boolean; alt: boolean; ctrl: boolean }> = {}) => ({
  key: k,
  metaKey: !!m.meta,
  ctrlKey: !!m.ctrl,
  shiftKey: !!m.shift,
  altKey: !!m.alt,
});

/** A stand-in element: contains itself and its listed descendants. */
function node(name: string, children: FakeNode[] = []): FakeNode {
  const n: FakeNode = {
    name,
    children,
    contains(other) {
      return other === n || n.children.some((c) => c.contains(other));
    },
  };
  return n;
}
interface FakeNode extends Node {
  name: string;
  children: FakeNode[];
  contains(other: Node | null): boolean;
}

const ctx = (over: Partial<{ overlay: FakeNode | null; focus: FakeNode | null; typing: boolean; form: FakeNode | null }> = {}) => ({ overlay: null, focus: null, typing: false, prefix: [] as Chord[], ...over });

type Spec = BindingSpec<FakeNode> & { name: string };
const first = (e: ReturnType<typeof key>, specs: Spec[], c = ctx()) => candidates(e, specs, c).find((x) => x.full)?.binding.name;

describe("chords", () => {
  it("reads mod as Cmd or Ctrl", () => {
    const c = parseChord("mod+enter");
    expect(matches(key("Enter", { meta: true }), c)).toBe(true);
    expect(matches(key("Enter", { ctrl: true }), c)).toBe(true);
    expect(matches(key("Enter"), c)).toBe(false);
  });

  it("asks no Shift of a shifted character, but keeps Shift strict for letters", () => {
    expect(matches(key("?", { shift: true }), parseChord("?"))).toBe(true);
    expect(matches(key("J", { shift: true }), parseChord("j"))).toBe(false);
    expect(matches(key("D", { meta: true, shift: true }), parseChord("mod+shift+d"))).toBe(true);
  });

  it("calls a character key with no modifier a single key, and leaves chords, Enter, Esc and arrows out", () => {
    for (const k of ["j", "?", "g t", "1", "[", "space"]) expect(isSingleKey(k)).toBe(true);
    for (const k of ["mod+k", "mod+/", "alt+j", "enter", "escape", "arrowdown"]) expect(isSingleKey(k)).toBe(false);
  });

  it("prints keys the way the sheet shows them", () => {
    expect(displayKeys("mod+enter")).toBe("⌘↵");
    expect(displayKeys("g t")).toBe("G then T");
    expect(displayKeys("?")).toBe("?");
    expect(displayKeys("escape")).toBe("Esc");
  });
});

describe("who gets the key", () => {
  it("gives a page key over a global one, and the later of two page keys", () => {
    const specs: Spec[] = [
      { name: "stage", keys: "1", layer: "global", order: 1 },
      { name: "citation", keys: "1", layer: "page", order: 2 },
      { name: "choice", keys: "1", layer: "page", order: 3 },
    ];
    expect(first(key("1"), specs)).toBe("choice");
  });

  it("runs a region's key only while focus is inside it, innermost first", () => {
    const inner = node("field");
    const form = node("form", [inner]);
    const list = node("list");
    const specs: Spec[] = [
      { name: "page", keys: "mod+enter", layer: "page", order: 1 },
      { name: "outer", keys: "mod+enter", layer: "region", within: node("page", [form]), order: 2 },
      { name: "form", keys: "mod+enter", layer: "region", within: form, order: 3 },
      { name: "list", keys: "mod+enter", layer: "region", within: list, order: 4 },
    ];
    expect(first(key("Enter", { meta: true }), specs, ctx({ focus: inner }))).toBe("form");
    expect(first(key("Enter", { meta: true }), specs, ctx({ focus: null }))).toBe("page");
  });

  it("keeps single keys out of text fields but lets chords and Esc through", () => {
    const specs: Spec[] = [
      { name: "next", keys: "j", layer: "page", order: 1 },
      { name: "record", keys: "mod+enter", layer: "page", order: 2 },
      { name: "cancel", keys: "escape", layer: "page", order: 3 },
    ];
    const typing = ctx({ typing: true });
    expect(first(key("j"), specs, typing)).toBeUndefined();
    expect(first(key("Enter", { ctrl: true }), specs, typing)).toBe("record");
    expect(first(key("Escape"), specs, typing)).toBe("cancel");
  });

  it("keeps page letters out of a form, but lets the form's own keys and chords run", () => {
    const radio = node("radio");
    const form = node("form", [radio]);
    const specs: Spec[] = [
      { name: "next", keys: "j", layer: "page", order: 1 },
      { name: "choice", keys: "1", layer: "region", within: form, order: 2 },
      { name: "record", keys: "mod+enter", layer: "page", order: 3 },
    ];
    const inForm = ctx({ focus: radio, form });
    expect(first(key("j"), specs, inForm)).toBeUndefined();
    expect(first(key("1"), specs, inForm)).toBe("choice");
    expect(first(key("Enter", { meta: true }), specs, inForm)).toBe("record");
  });

  it("runs a form's page-wide choices from outside the form and from inside it", () => {
    const radio = node("radio");
    const form = node("form", [radio]);
    const specs: Spec[] = [
      { name: "stage", keys: "2", layer: "global", order: 1 },
      { name: "choice", keys: "2", layer: "page", within: form, order: 2 },
    ];
    expect(first(key("2"), specs)).toBe("choice");
    expect(first(key("2"), specs, ctx({ focus: radio, form }))).toBe("choice");
  });

  it("lets an open overlay own the keyboard", () => {
    const form = node("dialog-form");
    const dialog = node("dialog", [form]);
    const specs: Spec[] = [
      { name: "page-next", keys: "j", layer: "page", order: 1 },
      { name: "dialog-record", keys: "mod+enter", layer: "region", within: form, order: 2 },
      { name: "page-record", keys: "mod+enter", layer: "page", order: 3 },
    ];
    const open = ctx({ overlay: dialog, focus: form });
    expect(first(key("j"), specs, open)).toBeUndefined();
    expect(first(key("Enter", { meta: true }), specs, open)).toBe("dialog-record");
  });

  it("follows a sequence from its first key", () => {
    const specs: Spec[] = [{ name: "today", keys: "g t", layer: "global", order: 1 }];
    const start = candidates(key("g"), specs, ctx());
    expect(start).toHaveLength(1);
    expect(start[0].full).toBe(false);
    expect(first(key("t"), specs, { ...ctx(), prefix: [parseChord("g")] })).toBe("today");
    expect(first(key("t"), specs)).toBeUndefined();
  });

  it("gives Ask its keys while focus is in the panel, and stands the page down there", () => {
    const composer = node("composer");
    const panel = node("ask", [composer]);
    const form = node("page-form");
    const specs: Spec[] = [
      { name: "shell-esc", keys: "escape", layer: "global", order: 1 },
      { name: "page-esc", keys: "escape", layer: "page", order: 2 },
      { name: "form-esc", keys: "escape", layer: "region", within: node("page-region", [form]), order: 3 },
      { name: "stop", keys: "escape", layer: "ask", within: panel, order: 4 },
      { name: "palette", keys: "mod+k", layer: "global", order: 5 },
      { name: "next", keys: "j", layer: "page", order: 6 },
    ];
    const inAsk = ctx({ focus: composer, typing: true });
    expect(candidates(key("Escape"), specs, inAsk).map((c) => c.binding.name)).toEqual(["stop", "shell-esc"]);
    expect(first(key("k", { meta: true }), specs, inAsk)).toBe("palette");
    // On a button in the panel, not typing: the page's letters still don't reach past Ask.
    expect(first(key("j"), specs, ctx({ focus: panel }))).toBeUndefined();
    // Outside the panel, Ask's keys don't run and the page's do.
    expect(first(key("Escape"), specs, ctx({ focus: form }))).toBe("form-esc");
    expect(first(key("Escape"), specs)).toBe("page-esc");
  });

  it("keeps the panel Ask's while its Esc is off, so the key passes to the shell, not the page", () => {
    const panel = node("ask");
    const specs: Spec[] = [
      { name: "shell-esc", keys: "escape", layer: "global", order: 1 },
      { name: "page-esc", keys: "escape", layer: "page", order: 2 },
      { name: "stop", keys: "escape", layer: "ask", within: panel, order: 3, enabled: false },
    ];
    expect(first(key("Escape"), specs, ctx({ focus: panel }))).toBe("shell-esc");
  });

  it("skips a disabled binding", () => {
    const specs: Spec[] = [
      { name: "off", keys: "e", layer: "page", order: 2, enabled: false },
      { name: "on", keys: "e", layer: "page", order: 1 },
    ];
    expect(first(key("e"), specs)).toBe("on");
  });
});
