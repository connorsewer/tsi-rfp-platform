import { describe, expect, it } from "vitest";
import {
  comments,
  nameHash,
  repoWordCounts,
  TAG_RULES,
  tagHits,
  wordHits,
} from "./comment-guard";
import { WORDS_LEFT } from "./comment-guard-left";

/**
 * CONVENTIONS.comments and CONVENTIONS.names: a comment says what the code can't, and where a change came from (an audit id, a review
 * round, a PR number, a date, who asked) goes in the commit and the PR. No team, client or buyer name goes in source,
 * tests or fixtures: use invented ones. The tags have a zero rule; the dates, PR numbers and names already in the tree
 * are counted in comment-guard-left.ts, which only goes down.
 */
describe("comment guard", () => {
  const counts = repoWordCounts();

  it("no comment carries an audit id, review round, work-order step or PR pointer", () => {
    expect(
      [...counts]
        .filter(([key]) => key.endsWith(":tag"))
        .flatMap(([, c]) => c.hits),
    ).toEqual([]);
  }, 120_000);

  it("adds no date or PR number to a comment, and no team, client or buyer name anywhere", () => {
    const more = [...counts]
      .filter(
        ([key, c]) => !key.endsWith(":tag") && c.n > (WORDS_LEFT[key] ?? 0),
      )
      .map(
        ([key, c]) =>
          `${key} has ${c.n}, allowed ${WORDS_LEFT[key] ?? 0}: ${c.hits.join(" | ")}`,
      );
    expect(more).toEqual([]);
  });

  it("lowers comment-guard-left.ts when one is taken out", () => {
    const fewer = Object.entries(WORDS_LEFT)
      .filter(([key, n]) => (counts.get(key)?.n ?? 0) < n)
      .map(([key, n]) => `${key}: ${n} → ${counts.get(key)?.n ?? 0}`);
    expect(fewer).toEqual([]);
  });
});

/** Invented names stand in for the real list, which is kept only as hashes. */
const INVENTED = new Set(
  ["Zelda", "Ottoline", "ACMEX", "BRAVOU", "Port of Zelmora"].map(nameHash),
);

describe("the rules", () => {
  const rules = (text: string, file = "src/a/b.ts") =>
    wordHits(file, text, INVENTED).map((h) => `${h.rule} ${h.hit}`);

  it("find where a change came from in a comment", () => {
    expect(
      rules(
        "// A row keeps its place (Zelda, 11-04: see #1144 and #1146).\nconst a = 1;",
      ),
    ).toEqual(["date 11-04", "pr #1144", "pr #1146", "name Zelda"]);
    expect(
      rules(
        "/** Live as it stood on 2026-11-12 (Ottoline, Nov 4). */\nexport const b = 2;",
      ),
    ).toEqual(["date 2026-11-12", "date Nov 4", "name Ottoline"]);
    expect(
      rules("// From the ACMEX walk, PR A of the BRAVOU fix.\nconst c = 3;"),
    ).toEqual(["name ACMEX", "name BRAVOU"]);
  });

  it("find a name of several words, whose words alone name no one, anywhere in a file", () => {
    expect(rules('const buyer = { name: "Port of Zelmora" }; // the PORT OF ZELMORA bid\nconst town = "Zelmora";')).toEqual([
      "name Port of Zelmora",
      "name PORT OF ZELMORA",
    ]);
    expect(rules('const a = "Port of\nZelmora", b = "Port Zelmora";')).toEqual([]);
  });

  it("let a quoted example, a string, a time and a range through", () => {
    const text = [
      '// A day typed as "2026-11-17" or "Nov 17" moves the grid; the label reads "#134 · See the form".',
      "// 12:30 AM Eastern on Nov 20 is still Nov 19 in Central. Rows 1-10 stay, and D-376 holds.",
      'const at = "2026-11-07T15:00:00.000Z";',
      "const note = `Row #195 after #186`;",
      "const color = '#333'; // HTML &#160; is a space, and the border is #999 or #1a2b3c.",
      "// Pages 10-12 load in 10-15 seconds, between 01-31 of each month.",
    ].join("\n");
    expect(rules(text)).toEqual([]);
  });

  it("find a name in a string, a fixture and JSX text, as a whole word only", () => {
    expect(
      rules(
        'const who = { name: "Zelda Neal" };\nconst p = <p>Ask Ottoline</p>;',
        "src/a/b.tsx",
      ),
    ).toEqual(["name Zelda", "name Ottoline"]);
    expect(rules('const t = "ZELDA and ottoline";')).toEqual([
      "name ZELDA",
      "name ottoline",
    ]);
    expect(
      rules('const s = "Zeldas and Ottolinen, acmexes and madeByZelda";'),
    ).toEqual([]);
  });

  it("read comments only, never the same words in a string", () => {
    const sample = [
      "// Audit A5-09: a tag",
      'const s = "Audit A5-09: not a comment";',
      "/* WO-ask step 2 */",
    ].join("\n");
    expect(
      comments("sample.ts", sample).flatMap((c) => tagHits(c.text)),
    ).toEqual(["Audit <id>", "WO-<name> step"]);
    expect(TAG_RULES.length).toBeGreaterThan(0);
    expect(comments("a.tsx", "const p = <p>// Audit A5-09 {/* kept */}</p>;").map((c) => c.text)).toEqual(["/* kept */"]);
  });
});
