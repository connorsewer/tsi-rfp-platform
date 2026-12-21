/** D-646. Every relative link in a kept Markdown file names a file or folder that exists. */
import { posix } from "node:path";

export type DeadLink = { file: string; link: string };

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

const notAFile = (target: string) =>
  target === "" ||
  target.startsWith("#") ||
  target.startsWith("/") ||
  /^[a-z][a-z0-9+.-]*:/i.test(target);

export function relativeLinks(text: string): string[] {
  const plain = withoutCode(text);
  const targets = [
    ...[...plain.matchAll(INLINE)].map((m) => m[1]),
    ...[...plain.matchAll(REFERENCE)].map((m) => m[1]),
  ].map((t) => t.replace(/^<|>$/g, ""));
  return targets.filter((t) => !notAFile(t));
}

function resolve(file: string, link: string): string | null {
  const bare = link.split("#")[0].split("?")[0];
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch {}
  const joined = posix.normalize(posix.join(posix.dirname(file), decoded));
  if (joined === ".." || joined.startsWith("../")) return null;
  return joined.replace(/\/+$/, "") || ".";
}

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
