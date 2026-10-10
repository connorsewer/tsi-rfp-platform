import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Pin } from "./open-ask";
import { droppedLine, pinInto, pinsToSend, TRAY_MAX } from "./tray";

// R2: the tray's rules, and the row menus that fill it.

const pin = (n: number, extra: Partial<Pin> = {}): Pin => ({ kind: "task", id: `t${n}`, rfp_id: "r1", label: `Task ${n}`, ...extra });
const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("the tray", () => {
  it("keeps each record once, where it was first added", () => {
    const { tray, dropped } = pinInto([pin(1), pin(2)], [pin(1), pin(3)]);
    expect(tray.map((p) => p.id)).toEqual(["t1", "t2", "t3"]);
    expect(dropped).toEqual([]);
  });

  it("holds at most eight: a ninth takes the oldest's place and the row says so", () => {
    const full = Array.from({ length: TRAY_MAX }, (_, i) => pin(i + 1));
    const { tray, dropped } = pinInto(full, [pin(9)]);
    expect(tray).toHaveLength(TRAY_MAX);
    expect(tray.at(-1)?.id).toBe("t9");
    expect(dropped.map((p) => p.id)).toEqual(["t1"]);
    expect(droppedLine(dropped)).toBe("Ask holds 8 added records, so Task 1 came off.");
    expect(droppedLine([])).toBeNull();
  });

  it("sends kind, id and RFP, never the chip's name", () => {
    const sent = pinsToSend([pin(1), { kind: "rfp", id: "r1", label: "SGI" }]);
    expect(sent).toEqual([{ kind: "task", id: "t1", rfp_id: "r1" }, { kind: "rfp", id: "r1" }]);
    expect(JSON.stringify(sent)).not.toContain("label");
    expect(pinsToSend([])).toBeUndefined();
  });
});

describe("Add to Ask on the row menus", () => {
  it.each([
    ["src/components/rfp/portfolio/portfolio-table.tsx", ["rfp"]],
    ["src/components/decide/plan-rows.tsx", ["task", "milestone"]],
    ["src/components/write/answer-acts.tsx", ["question"]],
  ])("%s has one per menu, with its kind", (file, kinds) => {
    const kindsSeen = [...src(file).matchAll(/<AddToAskItem pin=\{\{ kind: "(\w+)"/g)].map((m) => m[1]);
    expect(kindsSeen).toEqual(kinds);
  });

  it("is a menu item that opens Ask with the pin, only while Ask is on", () => {
    const s = src("src/components/ask/add-to-ask.tsx");
    expect(s).toMatch(/if \(!on\) return null;/);
    expect(s).toMatch(/openAsk\(\{.*items: \[/);
    expect(s).not.toMatch(/router|location\.(assign|href\s*=)/);
  });

  it("chips carry their own remove, and the tray adds no live region and no link", () => {
    const s = src("src/components/ask/composer.tsx");
    expect(s).toMatch(/`Remove \$\{/);
    const block = s.slice(s.indexOf("pins"), s.lastIndexOf("pinNote") + 200);
    expect(block).not.toMatch(/role="status"|aria-live|<a |TextLink|href=/);
  });

  it("New conversation clears the pins, and an older conversation opens with none", () => {
    const s = src("src/components/ask/ask-panel.tsx");
    const fresh = s.slice(s.indexOf("const newConversation"), s.indexOf("const newConversation") + 300);
    expect(fresh).toMatch(/setPins\(\[\]\)/);
    // R9: the popover and the full-size column pick through the same function.
    expect(s).toMatch(/const pickConversation = \(id: string\) => \{[^}]*if \(id !== askId\) \{\s*setPins\(\[\]\)/);
    expect(s.match(/onPick=\{pickConversation\}/g)).toHaveLength(2);
  });
});
