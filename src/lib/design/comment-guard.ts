import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { createHash } from "node:crypto";

/**
 * The comment guard's rules (comment-guard.test.ts, AGENTS.md "Conventions"). A comment says what the code can't: a
 * rule, a decision (`D-NNN`), an outside quirk. Where a change came from goes in the commit and the PR. Names of the
 * team, clients and buyers stay out of source, tests and fixtures, which use invented ones.
 */

/** Where-from tags. Each one is a zero rule. */
export const TAG_RULES: Array<[string, RegExp]> = [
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
  [
    "Audit <id>",
    /\b(?:[Dd]esign )?[Aa]udit (?:\d{1,2} )?[A-Z]{1,2}\d?-?\d{1,2}[a-z]?(?![\w-])/,
  ],
];

/**
 * People and organizations: the team, and the clients and buyers whose RFPs Signet has read, as the first 16 hex
 * characters of the sha256 of the word in lower case, so any case matches. Hashes keep the names themselves out of the repo, as the rule asks.
 * Only distinctive words: no state or city, which address lists in the app use. A buyer whose words are each common,
 * such as a city's own government, goes in whole, as up to four words with one space between them. To add one, run
 * `node -p 'require("crypto").createHash("sha256").update(process.argv[1].toLowerCase()).digest("hex").slice(0, 16)' 'Word or words'`.
 */
export const NAME_HASHES: ReadonlySet<string> = new Set([
  "cc0b8a95a883bc0b",
  "14a481495ee5ab0e",
  "f71c819a5ad3c36f",
  "3c6efb268bde2923",
  "4bbfa1f1b0462b48",
  "d233633d9524e84c",
  "a7e4962f7840041e",
  "c7892a239e9ccccb",
  "71fce44333377589",
  "cce4bcea63748e8c",
  "9e66a118b9a0fb8c",
  "0bf8227cc7af3074",
  "30b6ab9429f76e55",
  "80e1667d8ec5f815",
  "b9b7a97552a87d84",
  "77f951ab59ee0f81",
  "1a8541073bc56b05",
  "f238220afdc008ee",
  "794648ff49442904",
  "7486a64bc600413c",
  "f40f00e508237579",
  "bc68710de42ed71c",
  "ef749ad6a9cf7129",
]);

export const nameHash = (word: string) =>
  createHash("sha256").update(word.toLowerCase()).digest("hex").slice(0, 16);

const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?";

/** A day written as where a change came from. A quoted day is an example of a format and is read out first. */
const DATE = new RegExp(
  [
    /\b20\d\d-[01]\d-[0-3]\d(?!\d)/.source,
    // A month-day only where it says who or when: "(Name, 11-04", "Name 11-04:", "retro 11-09", "live (11-19)". A
    // range such as "pages 10-12" passes.
    /(?<=\((?:[A-Z][a-z]+,? )?|, |\bretro |\bon )(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\w-]|\.\d)|(?<=\b[A-Z][a-z]+ )(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?=:)/
      .source,
    // A month and day that closes an aside: "(Zelda, Nov 4)" or "(Nov 11: ...".
    `\\b${MONTH} \\d{1,2}(?:, 20\\d\\d)?(?=[):])`,
  ].join("|"),
  "g",
);
/** A PR number: four or five digits, or three where a pointer reads ("(#763)", "on #778", "#120 and"). A color such as #333 passes. */
const PR =
  /(?<![\w&])#\d{4,5}\b|(?<=\(|\b(?:on|after|see|since|from|in|by|and|or) |, )#\d{3}\b(?![\w-])/g;
const WORD = /\b[A-Za-z]+\b/g;
/** The most words a name in NAME_HASHES has. */
const NAME_WORDS = 4;

/** Double-quoted, curly-quoted and backticked spans of a comment, blanked so their length and places stay. */
const QUOTED = /"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g;

/** The files the guard reads, repo-relative: source, tests and scripts. These three files name what they look for. */
const DIRS = ["src", "tests", "scripts"];
const KEPT = new Set([
  "src/lib/design/comment-guard.ts",
  "src/lib/design/comment-guard.test.ts",
  "src/lib/design/comment-guard-left.ts",
]);

export function sources(root: string, dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" ? [] : sources(root, path);
    return /\.(?:[cm]?[jt]sx?)$/.test(name) && !name.endsWith(".d.ts")
      ? [relative(root, path).split("\\").join("/")]
      : [];
  });
}

/** Every comment in a file, with the line it starts on, read with the TypeScript tokenizer: strings, templates and regexes are not comments. */
export function comments(
  file: string,
  text: string,
): Array<{ line: number; text: string; raw: string }> {
  const kind = /\.[cm]?jsx?$/.test(file)
    ? file.endsWith("x")
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.JS
    : file.endsWith("x")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const found = new Map<number, string>();
  // JSX text that reads like a comment ("<p>// a</p>") is trailing trivia to the scanner, so it is dropped after the walk.
  const jsxText: Array<[number, number]> = [];
  const visit = (node: ts.Node) => {
    const kids = node.getChildren(sf);
    if (kids.length === 0) {
      if (
        node.kind === ts.SyntaxKind.JsxText ||
        node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces
      ) {
        jsxText.push([node.pos, node.end]);
        return;
      }
      for (const r of [
        ...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []),
        ...(ts.getTrailingCommentRanges(text, node.getEnd()) ?? []),
      ]) {
        found.set(r.pos, text.slice(r.pos, r.end));
      }
      return;
    }
    for (const k of kids) visit(k);
  };
  visit(sf);
  return [...found]
    .filter(([pos]) => !jsxText.some(([from, to]) => pos >= from && pos < to))
    .sort(([a], [b]) => a - b)
    .map(([pos, raw]) => ({
      line: sf.getLineAndCharacterOfPosition(pos).line + 1,
      text: raw.replace(/\s*\n\s*\*?\s*/g, " "),
      raw,
    }));
}

export function tagHits(comment: string): string[] {
  return TAG_RULES.filter(([, re]) => re.test(comment)).map(([name]) => name);
}

export type WordRule = "date" | "pr" | "name";
export type WordHit = { rule: WordRule; line: number; hit: string };

const lineAt = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;

/** Dates and PR numbers in a file's comments, and names anywhere in it, in that order. `names` is for tests, which use invented ones. */
export function wordHits(
  file: string,
  text: string,
  names: ReadonlySet<string> = NAME_HASHES,
): WordHit[] {
  const notes = comments(file, text).map((c) => ({
    line: c.line,
    text: c.text.replace(QUOTED, (q) => " ".repeat(q.length)),
  }));
  const inComments = (rule: WordRule, re: RegExp) =>
    notes.flatMap((c) =>
      [...c.text.matchAll(re)].map((m) => ({ rule, line: c.line, hit: m[0] })),
    );
  const seen = new Map<string, boolean>();
  const isName = (words: string) => {
    if (!seen.has(words)) seen.set(words, names.has(nameHash(words)));
    return seen.get(words)!;
  };
  // A name is one word, or up to NAME_WORDS words with only spaces or tabs between them on one line.
  const words = [...text.matchAll(WORD)];
  const found: WordHit[] = [];
  words.forEach((first, i) => {
    let phrase = first[0];
    for (let n = 1; n <= NAME_WORDS && i + n <= words.length; n++) {
      if (n > 1) {
        const prev = words[i + n - 2];
        const next = words[i + n - 1];
        if (!/^[ \t]+$/.test(text.slice(prev.index + prev[0].length, next.index))) break;
        phrase += ` ${next[0]}`;
      }
      if (isName(phrase)) found.push({ rule: "name", line: lineAt(text, first.index), hit: text.slice(first.index, words[i + n - 1].index + words[i + n - 1][0].length) });
    }
  });
  return [...inComments("date", DATE), ...inComments("pr", PR), ...found];
}

/** Hits by `path:rule` across the guard's folders: `tag` for where-from tags, and each word rule. */
export function repoWordCounts(
  root = process.cwd(),
): Map<string, { n: number; hits: string[] }> {
  const out = new Map<string, { n: number; hits: string[] }>();
  const add = (key: string, hit: string) => {
    const c = out.get(key) ?? { n: 0, hits: [] };
    c.n += 1;
    c.hits.push(hit);
    out.set(key, c);
  };
  for (const file of DIRS.flatMap((d) => sources(root, join(root, d)))) {
    if (KEPT.has(file)) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const c of comments(file, text))
      for (const name of tagHits(c.text))
        add(`${file}:tag`, `${file}:${c.line}: ${name}`);
    for (const h of wordHits(file, text))
      add(`${file}:${h.rule}`, `${h.line}: ${h.hit}`);
  }
  return out;
}
