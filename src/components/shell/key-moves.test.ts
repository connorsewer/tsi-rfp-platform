import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-522: a held act (D-100) keeps its Undo through a shortcut marked `moves`, and is written first before any other.
 * The mark is per binding, never per key: "d" goes to the decision form on Decide and drafts an answer on Answers.
 * This reads every binding written as one line in the source and holds the mark to what its label says it does.
 */
function bindings(): Array<{ file: string; keys: string; label: string; moves: boolean }> {
  const out: Array<{ file: string; keys: string; label: string; moves: boolean }> = [];
  const walk = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (p.endsWith(".tsx")) {
        const src = fs.readFileSync(p, "utf8");
        for (const m of src.matchAll(/keys: "([^"]+)",(\s*moves: true,)?\s*label: (?:"([^"]+)"|`([^`]+)`)/g)) out.push({ file: p, keys: m[1], label: m[3] ?? m[4], moves: !!m[2] });
      }
    }
  };
  walk(path.join(process.cwd(), "src"));
  return out;
}

describe("shortcuts that only move keep a held act's Undo (D-522)", () => {
  const all = bindings();
  it("reads the app's bindings", () => expect(all.length).toBeGreaterThan(40));
  it("marks every binding that moves, opens, finds or closes", () => {
    const moving = all.filter((b) => /^(Next|Previous|Open|Find|Go to|Filter|Collapse|Move into|The keys)\b/.test(b.label) || /^(j|k|\/|escape|mod\+k|mod\+j)$/.test(b.keys));
    expect(moving.filter((b) => !b.moves).map((b) => `${b.file}: ${b.keys} ${b.label}`)).toEqual([]);
  });
  it("never marks one that writes, so the held act is written before it", () => {
    const writing = all.filter((b) => /^(Draft|Save|Record your|Record the|Confirm|Approve|Assign|Undo the last (read )?label)\b/.test(b.label));
    expect(writing.length).toBeGreaterThan(3);
    expect(writing.filter((b) => b.moves).map((b) => `${b.file}: ${b.keys} ${b.label}`)).toEqual([]);
  });
});
