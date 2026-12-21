/**
 * D-646. Every relative link in a Markdown file the repository keeps points at a file or folder that exists.
 * `npm run check:push` and the pre-push hook run it on the commit being sent (scripts/push-check.ts), so a PR
 * that deletes or moves a doc fixes the links to it in the same PR.
 */
import { posix } from "node:path";

export type DeadLink = { file: string; link: string };

/** Fenced blocks and code spans are examples, not links. */
function withoutCode(text: string): string {
  let fence: string | null = null;
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (fence === null || mark.startsWith(fence))) {
      fence = fence === null ? mark : null;
      continue;
    }
    if (fence === null) kept.push(line.replace(/(`+)[^`]*?\1/g, ""));
  }
  return kept.join("\n");
}

const INLINE =
  /!?\[(?:[^[\]]|\[[^\]]*\])*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE = /^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/gm;

/** A web link, a mail link, an anchor on the same page, or an app path such as `/content`. */
const notAFile = (target: string) =>
  target === "" ||
  target.startsWith("#") ||
  target.startsWith("/") ||
  /^[a-z][a-z0-9+.-]*:/i.test(target);

/** The link targets that name a file in the repository, as written. */
export function relativeLinks(text: string): string[] {
  const plain = withoutCode(text);
  const targets = [
    ...[...plain.matchAll(INLINE)].map((m) => m[1]),
    ...[...plain.matchAll(REFERENCE)].map((m) => m[1]),
  ].map((t) => t.replace(/^<|>$/g, ""));
  return targets.filter((t) => !notAFile(t));
}

/** The repository path a link in `file` names, or null when it leaves the repository. */
function resolve(file: string, link: string): string | null {
  const bare = link.split("#")[0].split("?")[0];
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    // A stray % is read as written.
  }
  const joined = posix.normalize(posix.join(posix.dirname(file), decoded));
  if (joined === ".." || joined.startsWith("../")) return null;
  return joined.replace(/\/+$/, "") || ".";
}

/** `exists` answers for a file or a folder path in the same tree as `files`. */
export function deadLinks(
  files: { path: string; text: string }[],
  exists: (path: string) => boolean,
): DeadLink[] {
  return files.flatMap(({ path, text }) =>
    relativeLinks(text)
      .filter((link) => {
        const target = resolve(path, link);
        return target === null || !exists(target);
      })
      .map((link) => ({ file: path, link })),
  );
}
