import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_MENTIONS } from "@/lib/ask/mentions";
import { insertName, mentionsIn, peopleFor, typingAt } from "./mentions";

const roster = [
  { person_id: "p-joel", name: "Joel Petersen" },
  { person_id: "p-neil", name: "Neil Brooks" },
  { person_id: "p-nikki", name: "Nikki Parker" },
];

describe("the @ and / menus (R5b)", () => {
  it("opens @ at the start of a word, across one space, and / only as the first character", () => {
    expect(typingAt("Ask @ne", 7)).toEqual({ menu: "@", query: "ne", from: 4 });
    expect(typingAt("@Neil Br", 8)).toEqual({ menu: "@", query: "Neil Br", from: 0 });
    expect(typingAt("mail@tsi", 8)).toBeNull();
    expect(typingAt("Ask @Neil Brooks about", 22)).toBeNull();
    expect(typingAt("/dra", 4)).toEqual({ menu: "/", query: "dra", from: 0 });
    expect(typingAt("Ask /draft", 10)).toBeNull();
    expect(typingAt("/draft now", 10)).toBeNull();
  });

  it("matches each typed word to the start of a word in the name", () => {
    expect(peopleFor(roster, "n").map((p) => p.name)).toEqual(["Neil Brooks", "Nikki Parker"]);
    expect(peopleFor(roster, "ni pa").map((p) => p.name)).toEqual(["Nikki Parker"]);
    expect(peopleFor(roster, "rooks")).toEqual([]);
  });

  it("writes the full name where @ was typed, and the caret after it", () => {
    const text = "Ask @ne about #34";
    const typing = typingAt(text, 7)!;
    expect(insertName(text, typing, 7, "Neil Brooks")).toEqual({ text: "Ask @Neil Brooks about #34", caret: 17 });
  });

  it("sends only the picked people still named in the words: a pick deleted from the text sends nothing", () => {
    const picked = [roster[1], roster[2]];
    expect(mentionsIn("Ask @Neil Brooks and @Nikki Parker", picked)).toEqual([{ person_id: "p-neil" }, { person_id: "p-nikki" }]);
    expect(mentionsIn("Ask @Nikki Parker", picked)).toEqual([{ person_id: "p-nikki" }]);
    expect(mentionsIn("Ask Neil Brooks", picked)).toEqual([]);
    expect(mentionsIn("Ask @Neil Brooksy", picked)).toEqual([]);
  });

  it("never mentions anyone the person didn't pick, even when the words name them", () => {
    expect(mentionsIn("Ask @Joel Petersen to approve the pricing", [roster[1]])).toEqual([]);
  });
});

describe("the cap the server holds (S2d-3)", () => {
  it("sends at most as many mentions as POST /api/ask takes", () => {
    const many = Array.from({ length: MAX_MENTIONS + 3 }, (_, i) => ({ person_id: `p${i}`, name: `Person${i} Test` }));
    expect(mentionsIn(many.map((p) => `@${p.name}`).join(" "), many)).toHaveLength(MAX_MENTIONS);
  });
});

describe("the panel's side of a pick (review on #484)", () => {
  const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");
  const menu = readFileSync("src/components/ask/composer-menu.tsx", "utf8");

  it("forgets picks once the message is sent, and when an edit starts or stops", () => {
    expect(panel).toMatch(/if \(!dispatch\(message, contextNow\(\), mentionsIn\(message, mentioned\)\)\) return;\s*setDraft\(""\);\s*\/\/[^\n]*\n\s*setMentioned\(\[\]\);/);
    expect(panel).toMatch(/setEditing\(turn\);\s*setDraft\(turn\.question\);\s*\/\/[^\n]*\n\s*setMentioned\(\[\]\);/);
    expect(panel).toMatch(/setEditing\(null\);\s*setDraft\(""\);\s*setMentioned\(\[\]\);/);
  });

  it("adds no live region of its own: the panel has one", () => {
    expect(menu).not.toMatch(/role="(status|alert|log)"|aria-live/);
  });
});

describe("GET /api/ask/people", () => {
  const route = readFileSync("src/app/api/ask/people/route.ts", "utf8");
  it("answers Ask off before anything is read, then a signed-out person, and reads the roster last", () => {
    expect(route.indexOf("askOn()")).toBeGreaterThan(-1);
    expect(route.indexOf("askOn()")).toBeLessThan(route.indexOf("currentMe()"));
    expect(route.indexOf("currentMe()")).toBeLessThan(route.indexOf("getDb()"));
  });
  it("returns only a name and an id for each person on the picker roster", () => {
    expect(route).toMatch(/pickerRoster\(getDb\(\)\)\.map\(\(p\) => \(\{ person_id: p\.person_id, name: p\.name \}\)\)/);
  });
});
