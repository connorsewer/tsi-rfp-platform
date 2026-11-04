import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * D-373. A dialog's description and an empty state say one sentence (the words audit, D-360 to D-366): what
 * happens, or what is missing. A second sentence is the sign a layout needs fixing instead (a placeholder, a
 * better button name, an InfoTip). Trust and safety lines that were kept on purpose are counted in
 * one-sentence-left.ts, which only counts down.
 */

/** The parts whose words are counted. A description's words are its children; an empty state's are its title and body. */
const DESCRIPTIONS = new Set(["DialogDescription", "AlertDialogDescription", "SheetDescription"]);
const EMPTY = "EmptyState";

/** Short forms whose full stop does not end a sentence. */
const NOT_AN_END = /\b(?:e\.g|i\.e|No|vs|etc|Mr|Ms|Dr|U\.S)\.$/;

/** How many sentences a line has: each run of words that ends at a full stop, a question or an exclamation mark, and any words after the last one. */
export function sentences(text: string): number {
  let n = 0;
  let from = 0;
  const flat = text.replace(/\s+/g, " ").trim();
  for (let i = 0; i < flat.length; i++) {
    const c = flat[i];
    if (c !== "." && c !== "?" && c !== "!") continue;
    // An ellipsis, a decimal or a file name ("v1.2", ".docx") goes on.
    if (c === "." && (flat[i + 1] === "." || /\w/.test(flat[i + 1] ?? "") || flat[i - 1] === ".")) continue;
    if (c === "." && NOT_AN_END.test(flat.slice(Math.max(0, i - 4), i + 1))) continue;
    // A closing quote or bracket belongs to the sentence it ends.
    let j = i + 1;
    while (j < flat.length && /[”"’')\]]/.test(flat[j])) j++;
    if (/[A-Za-z]/.test(flat.slice(from, i))) n++;
    from = j;
    i = j - 1;
  }
  if (/[A-Za-z]/.test(flat.slice(from))) n++;
  return n;
}

/**
 * The words a person reads in a node, as one line. A value only known when the page runs reads as “§”, which is not a sentence by itself; of
 * the two sides of a condition, the one with more sentences counts, since that is the longest a person sees.
 */
export function wordsOf(n: ts.Node): string {
  if (ts.isJsxText(n)) return n.getText().replace(/\s+/g, " ");
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => wordsOf(s.expression) + s.literal.text).join("");
  if (ts.isJsxExpression(n)) return n.expression ? wordsOf(n.expression) : "";
  if (ts.isParenthesizedExpression(n)) return wordsOf(n.expression);
  if (ts.isConditionalExpression(n)) {
    const [a, b] = [wordsOf(n.whenTrue), wordsOf(n.whenFalse)];
    return sentences(b) > sentences(a) ? b : a;
  }
  // `ok && <>…</>`: the words show when the condition holds.
  if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    const [a, b] = [wordsOf(n.left), wordsOf(n.right)];
    if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return b;
    return sentences(b) > sentences(a) ? b : a;
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return wordsOf(n.left) + wordsOf(n.right);
  if (ts.isJsxElement(n) || ts.isJsxFragment(n)) return n.children.map(wordsOf).join("");
  if (ts.isJsxSelfClosingElement(n)) return "§";
  if (n.kind === ts.SyntaxKind.NullKeyword || n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.TrueKeyword) return "";
  if (ts.isIdentifier(n) && n.text === "undefined") return "";
  return "§";
}

const tagName = (n: ts.JsxOpeningLikeElement) => n.tagName.getText();

/** Each description and empty state in a file with more than one sentence: its part, line and words. */
export function longCopy(code: string): Array<{ part: string; line: number; words: string; n: number }> {
  const sf = ts.createSourceFile("x.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: Array<{ part: string; line: number; words: string; n: number }> = [];
  const add = (part: string, at: ts.Node, words: string) => {
    const n = sentences(words);
    if (n > 1) out.push({ part, line: sf.getLineAndCharacterOfPosition(at.getStart()).line + 1, words: words.replace(/\s+/g, " ").trim(), n });
  };
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n) && DESCRIPTIONS.has(tagName(n.openingElement))) add(tagName(n.openingElement), n, n.children.map(wordsOf).join(""));
    if ((ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null)?.tagName.getText() === EMPTY) {
      const open = ts.isJsxElement(n) ? n.openingElement : (n as ts.JsxSelfClosingElement);
      const attr = (name: string) => {
        const a = open.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
        return a?.initializer ? wordsOf(a.initializer) : "";
      };
      const title = attr("title").trim();
      // A title with no stop of its own still reads as one sentence before the body.
      add(EMPTY, n, `${title}${title && !/[.!?”"]$/.test(title) ? "." : ""} ${attr("body")}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".tsx") && !/\.(?:test|spec)\.tsx$/.test(name) ? [path] : [];
  });
}

/** Each file and part with a description or empty state over one sentence, and how many: "components/x.tsx:EmptyState" → 2. */
export function longCopyCounts(src = join(process.cwd(), "src")): Map<string, { n: number; lines: number[]; words: string[] }> {
  const counts = new Map<string, { n: number; lines: number[]; words: string[] }>();
  for (const file of sources(src)) {
    const rel = file.slice(src.length + 1).split("\\").join("/");
    for (const hit of longCopy(readFileSync(file, "utf8"))) {
      const key = `${rel}:${hit.part}`;
      const c = counts.get(key) ?? { n: 0, lines: [], words: [] };
      c.n += 1;
      c.lines.push(hit.line);
      c.words.push(hit.words);
      counts.set(key, c);
    }
  }
  return counts;
}
