import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The browser's `title` tooltip never shows on keyboard focus or touch and can't
 * be styled, so the words a control or a state carries go in the shared tooltip (`Tip`). A `title`
 * stays only where it carries a truncated element's own words (DESIGN.md: nothing truncates
 * without them).
 *
 * The check reads every JSX `title` that reaches the DOM: on a lowercase element, or on one of the
 * parts below that pass their props through to one. A component that takes a `title` prop and
 * writes it onto an element is caught where it writes it, so its call sites need no list.
 */
const PASS_THROUGH = new Set(["Button", "Link", "TableCell", "TableHead", "DropdownMenuTrigger", "DropdownMenuItem", "Checkbox"]);
const TRUNCATES = /\b(truncate|line-clamp-\d|text-ellipsis)\b/;
// The Ask window's own; the Ask thread moves them.
const ALLOWED = new Set(["components/ask/ask-panel.tsx", "components/ask/trace-table.tsx"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** The opening tag of the JSX element around `node`, skipping expression containers and fragments. */
function parentOpening(node: ts.Node): ts.JsxOpeningElement | null {
  for (let p = node.parent; p; p = p.parent) if (ts.isJsxElement(p)) return p.openingElement;
  return null;
}

const src = join(process.cwd(), "src");

describe("native titles", () => {
  it("sit only on an element that truncates, carrying its words", () => {
    const offenders: string[] = [];
    for (const path of sources(src)) {
      const file = path.slice(src.length + 1);
      if (ALLOWED.has(file)) continue;
      // Parse only a file that writes a title: parsing all of them took seconds and timed out on a busy machine.
      const text = readFileSync(path, "utf8");
      if (!/\btitle\s*=/.test(text)) continue;
      const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isJsxAttribute(node) && node.name.getText(sf) === "title" && node.initializer) {
          const opening = node.parent.parent;
          const tag = opening.tagName.getText(sf);
          if (/^[a-z]/.test(tag) || PASS_THROUGH.has(tag)) {
            // The element's own opening tag (its whole className expression, conditional parts included), or the element
            // around it. Not what it holds: a title on a wrapper around a truncating child isn't that child's words.
            const element = ts.isJsxSelfClosingElement(opening) ? opening : opening.parent;
            const around = parentOpening(element);
            if (!TRUNCATES.test(opening.getText(sf)) && !(around && TRUNCATES.test(around.getText(sf)))) {
              offenders.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} <${tag}>`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it("never hands a Tip to another part's render, which would clone its own props onto the Tip and lose them", () => {
    const offenders = sources(src).filter((path) => /render=\{\s*<Tip\b/.test(readFileSync(path, "utf8"))).map((path) => path.slice(src.length + 1));
    expect(offenders).toEqual([]);
  });
});
