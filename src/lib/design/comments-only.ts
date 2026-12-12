import ts from "typescript";
import { comments } from "./comment-guard";

/**
 * D-617. Whether two versions of a file differ in their comments alone: the same code once TypeScript's printer drops
 * every comment, and the same directive comments, since a directive is code ("@vitest-environment", "@ts-expect-error",
 * "eslint-disable", "istanbul ignore"). `scripts/comments-only.ts` runs it over a PR's files.
 */

const DIRECTIVE = /^(@|#__PURE__|\/ <(reference|amd)|eslint[- ]|eslint$|istanbul |c8 |v8 |webpack[A-Z]|biome-|prettier-|global |jshint )/;

function code(path: string, text: string): string {
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, kind);
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

/** Each line of each comment, its markers taken off. */
const commentText = (path: string, text: string): string[] =>
  comments(path, text)
    .flatMap((c) => c.raw.replace(/^\/\/|^\/\*+|\*+\/$/g, "").split("\n"))
    .map((line) => line.replace(/^\s*\*?\s?/, "").trim());

/** What the comment budget counts. */
export const commentLines = (path: string, text: string): number => commentText(path, text).length;

export const directives = (path: string, text: string): string[] => commentText(path, text).filter((c) => DIRECTIVE.test(c));

export type CommentsOnly = { readonly same: true } | { readonly same: false; readonly why: string };

export function commentsOnly(path: string, before: string, after: string): CommentsOnly {
  if (code(path, before) !== code(path, after)) return { same: false, why: "the code differs once comments are dropped" };
  const kept = directives(path, after);
  const lost = directives(path, before).filter((d) => {
    const at = kept.indexOf(d);
    if (at === -1) return true;
    kept.splice(at, 1);
    return false;
  });
  if (lost.length > 0) return { same: false, why: `a directive comment was removed or changed: ${lost.join("; ")}` };
  if (kept.length > 0) return { same: false, why: `a directive comment was added: ${kept.join("; ")}` };
  return { same: true };
}
