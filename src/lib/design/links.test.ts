import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md "Blue has one job": a link inside a sentence is underlined at rest; one standing alone underlines on hover. Every link
 * takes its look from tsi/text-link.tsx (`TextLink`, `TextLink inline`, or `LINK_ALONE` / `LINK_INLINE` on an element that can't be a
 * TextLink), so the choice is made in one place. This fails on a hand-written `text-link` class anywhere else. Whether a link really sits
 * in a sentence is axe's half (link-in-text-block in the e2e run); this half keeps the looks from being copied by hand.
 *
 * A descendant selector (`[&_.text-link]:…`) styles links; it isn't one, so the dotted form is left alone.
 */
const OWNERS = new Set(["components/tsi/text-link.tsx", "components/ui/button.tsx"]);
// The Ask window's own (sent to the Ask thread 10-10); whoever fixes one deletes its line.
const ASK_PENDING = new Set<string>();
// Blue as a colour on something that isn't a link (a selected pill, a pressed citation, a tinted label inside a control), with how
// many each file holds. A new link in one of these files still fails: the count is exact.
const COLOUR_ONLY: Record<string, number> = {
  "components/evidence/cite-pill.tsx": 1,
  "components/review-link/source-pill.tsx": 1,
  "components/rfp/rfp-drawer.tsx": 1,
  "components/shell/command-palette.tsx": 1,
  "components/shell/top-bar.tsx": 1,
  "components/tsi/state-pill.tsx": 1,
  "components/write/expert-thread.tsx": 1,
  "components/write/version-select.tsx": 1,
};
const HAND_WRITTEN = /(?<![./\w-])text-link(?![\w-])/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");

describe("links", () => {
  it("take their look from TextLink, never a hand-written text-link class", () => {
    const offenders: string[] = [];
    for (const path of sources(src)) {
      const file = path.slice(src.length + 1);
      if (OWNERS.has(file) || ASK_PENDING.has(file)) continue;
      const hits = readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (HAND_WRITTEN.test(line) ? [`${file}:${i + 1}`] : []));
      if (hits.length !== (COLOUR_ONLY[file] ?? 0)) offenders.push(...hits);
    }
    expect(offenders).toEqual([]);
  });

  // axe's link-in-text-block only sees the pages the e2e run opens; this reads the source. A TextLink with words of the
  // sentence right before it ("are on <TextLink") or right after it ("</TextLink>, where") is in a sentence, so it says `inline`.
  it("marks a TextLink inside a sentence inline", () => {
    const offenders: string[] = [];
    for (const path of sources(src)) {
      if (!path.endsWith(".tsx")) continue;
      const text = readFileSync(path, "utf8");
      for (const m of text.matchAll(/<TextLink\b((?:=>|[^>])*)>[\s\S]*?<\/TextLink>/g)) {
        if (/\binline\b/.test(m[1])) continue;
        // Look back past spaces, line breaks and JSX's {" "} to the sentence's last character.
        const before = text.slice(Math.max(0, m.index - 80), m.index).replace(/(?:\s|\{" "\})+$/, " ");
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 3);
        const inSentence = (/(?:[A-Za-z,.;]|&\w+;) $/.test(before) && !/\breturn $/.test(before)) || /^[,.;]? [a-z]/.test(after);
        if (inSentence) offenders.push(`${path.slice(src.length + 1)}:${text.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the Ask window's list to files that still need it", () => {
    const stale = [...ASK_PENDING].filter((file) => !HAND_WRITTEN.test(readFileSync(join(src, file), "utf8")));
    expect(stale).toEqual([]);
  });
});
