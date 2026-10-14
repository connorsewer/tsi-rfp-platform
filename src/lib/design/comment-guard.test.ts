import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A comment says what the code can't: a rule, a decision (`D-NNN`), an outside quirk. Where a change
 * came from (an audit id, a review round, a work-order step, a PR number) goes in the commit and the
 * PR. This reads the comments of `src` with the TypeScript tokenizer (strings, templates and regexes
 * are not comments) and fails when one carries such a tag. AGENTS.md "Conventions" says the same.
 */
const ROOT = join(process.cwd(), "src");

/** Eval replay keys depend on the text of these, so their comments stay as they are. */
const KEPT = ["lib/ask/tools.ts", "lib/ask/manual", "lib/ask/views/", "lib/design/comment-guard.test.ts"];
/** Stripped once the open OCR PR merges. */
const NOT_YET = ["lib/ingest/passages/", "lib/chain/", "components/extract/", "app/rfps/[rfp_id]/package/"];

const TAGS: Array<[string, RegExp]> = [
  ["Oversight ... on #nnn", /\boversight\b[^\n]{0,30}\bon #\d+/i],
  ["WO-<name> step", /\bWO-[\w-]+ step\b/],
  ["day review En", /\bday review E\d/],
  ["red team R-nn", /\bred team R-\d/],
  ["Jev audit step", /\bJev audit step\b/],
  ["AI plan n", /\bAI plan \d/],
  ["conversion slice", /\bconversion slice\b/i],
  ["Wave n", /\bWave \d[a-z]?:/],
  ["PR #nnn", /\bPR #\d{3,}\b/],
  ["vault-v1.0.0", /vault-v1\.0\.0/],
  ["_system/scripts", /_system\/scripts/],
  ["Audit <id>", /\b(?:[Dd]esign )?[Aa]udit (?:\d{1,2} )?[A-Z]{1,2}\d?-?\d{1,2}[a-z]?(?![\w-])/],
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function comments(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map<number, string>();
  const visit = (node: ts.Node) => {
    const kids = node.getChildren(sf);
    if (kids.length === 0) {
      if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) return;
      for (const r of [...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []), ...(ts.getTrailingCommentRanges(text, node.getEnd()) ?? [])]) {
        found.set(r.pos, text.slice(r.pos, r.end).replace(/\s*\n\s*\*?\s*/g, " "));
      }
      return;
    }
    for (const k of kids) visit(k);
  };
  visit(sf);
  return [...found.values()];
}

describe("comment guard", () => {
  it("no comment carries an audit id, review round, work-order step or PR pointer", () => {
    const offenders: string[] = [];
    for (const file of sources(ROOT)) {
      const rel = relative(ROOT, file).split("\\").join("/");
      if ([...KEPT, ...NOT_YET].some((p) => rel.startsWith(p))) continue;
      for (const comment of comments(file, readFileSync(file, "utf8"))) {
        for (const [name, re] of TAGS) {
          const hit = re.exec(comment);
          if (hit) offenders.push(`${rel}: ${name}: ${hit[0]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  }, 120_000);

  it("catches a tag inside a comment and ignores the same words in a string", () => {
    const sample = ['// Audit A5-09: a tag', 'const s = "Audit A5-09: not a comment";', "/* WO-ask step 2 */"].join("\n");
    const hits = comments("sample.ts", sample).flatMap((c) => TAGS.filter(([, re]) => re.test(c)).map(([n]) => n));
    expect(hits).toEqual(["Audit <id>", "WO-<name> step"]);
  });
});
