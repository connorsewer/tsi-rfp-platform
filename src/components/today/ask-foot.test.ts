import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseChord } from "@/lib/keys/chord";
import { candidates, type BindingSpec, type Node } from "@/lib/keys/resolve";
import { toSend, type AskOpening } from "@/components/ask/open-ask";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const todayKeys = read("src/components/today/today-keys.tsx");
const foot = read("src/components/today/ask-foot.tsx");
const page = read("src/app/today/page.tsx");
const panel = read("src/components/ask/ask-panel.tsx");

/** A stand-in element: contains itself and its listed descendants. */
function node(children: Node[] = []): Node {
  const n: Node = { contains: (other) => other === n || children.some((c) => c.contains(other)) };
  return n;
}

// Today's keys as today-keys.tsx binds them: each `keys: "…"`, and the views' 1 to 3.
const bound = [...todayKeys.matchAll(/keys: "([^"]+)"/g)].map((m) => m[1]);
const keys = [...bound, ...(todayKeys.includes("keys: String(i + 1)") ? ["1", "2", "3"] : [])];
const specs: Array<BindingSpec & { keys: string }> = keys.map((k, order) => ({ keys: k, layer: "page", order }));
const press = (k: string) => {
  const c = parseChord(k);
  return { key: c.key, metaKey: c.mod, ctrlKey: false, shiftKey: c.shift, altKey: c.alt };
};

describe("Today's Ask field", () => {
  it("has focus: J, K and Today's other single keys stand down, so typing never moves the queue", () => {
    expect(keys).toEqual(expect.arrayContaining(["j", "k", "enter", "o", "1", "mod+enter"]));
    const field = node();
    const form = node([field]);
    const typing = { overlay: null, focus: field, typing: true, form, prefix: [] };
    for (const k of keys.filter((k) => !parseChord(k).mod)) expect(candidates(press(k), specs, typing), k).toEqual([]);
    // Out of the field, J moves as before.
    expect(candidates(press("j"), specs, { overlay: null, focus: null, typing: false, prefix: [] }).map((c) => c.binding.keys)).toEqual(["j"]);
  });

  it("has focus: ⌘↵ reaches Today's binding, which leaves it to the field, never the open act", () => {
    const field = node();
    const typing = { overlay: null, focus: field, typing: true, form: node([field]), prefix: [] };
    expect(candidates(press("mod+enter"), specs, typing).map((c) => c.binding.keys)).toEqual(["mod+enter"]);
    expect(foot).toMatch(/<form\s+data-ask-foot/);
    expect(todayKeys).toMatch(/keys: "mod\+enter",[\s\S]{0,120}run: \(e\) => \{\s*\/\/[^\n]*\n\s*if \(\(e\.target as HTMLElement \| null\)\?\.closest\?\.\("\[data-ask-foot\]"\)\) return false;/);
  });

  it("is a text field with Send, the same words as its name and placeholder, no hint and no ghost", () => {
    expect(foot).toContain('export const ASK_FOOT = "Ask about today\'s work";');
    expect(foot).toMatch(/<Input ref=\{field\} aria-label=\{ASK_FOOT\} placeholder=\{ASK_FOOT\}/);
    expect(foot).not.toMatch(/type="(?!submit)/);
    expect(foot).not.toMatch(/KbdHint|<kbd|useGhost/);
    expect(foot).toContain("<SendButton ready={!!words.trim()}");
  });

  it("sends the person's words as their turn, and puts them in the field when there are none (D-199)", () => {
    expect(foot).toContain("if (!launch || launch.open) return null;");
    expect(foot).toContain("if (!prompt) return field.current?.focus();");
    expect(foot).toMatch(/openAsk\(\{ view: `\$\{window\.location\.pathname\}\$\{window\.location\.search\}`, prompt, send: true \}\)/);
    // The panel sends a sent opening once and leaves any other prompt in the composer, unsent.
    expect(panel).toContain("if (opening.prompt && !opening.send) setDraft(opening.prompt);");
    expect(panel).toMatch(/const message = toSend\(took\);\s*if \(message\) sendOpening\(message\);/);
  });

  it("is sent once per press: a panel that mounts again on the shell's kept opening (Back, then Forward) sends nothing", () => {
    const press: AskOpening = { view: "/today", prompt: "What needs me first?", send: true };
    expect(toSend(press)).toBe("What needs me first?");
    // The same opening, taken again by a panel that mounted again: no second turn.
    expect(toSend(press)).toBeNull();
    expect(toSend(press)).toBeNull();
    // A second press is a new opening, and sends.
    expect(toSend({ ...press })).toBe("What needs me first?");
    // A prompt that wasn't sent waits in the composer; no opening sends nothing.
    expect(toSend({ view: "/today", prompt: "Tighten this" })).toBeNull();
    expect(toSend({ view: "/today", send: true })).toBeNull();
    expect(toSend(null)).toBeNull();
  });

  it("sits under the queue's scroller, drawn only while Ask is on", () => {
    expect(page).toMatch(/<div data-queue className="min-h-0 flex-1 overflow-y-auto">[\s\S]*?<\/div>\s*\{\/\*[^*]*\*\/\}\s*\{askOn\(\) && <AskFoot \/>\}\s*<\/>/);
  });
});
