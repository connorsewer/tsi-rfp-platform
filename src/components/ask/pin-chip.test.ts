import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// R2 touch (section 3b): a tray chip's name links to its record and previews it, under design's C2, C4 and C5.

const chip = readFileSync("src/components/ask/pin-chip.tsx", "utf8");
const composer = readFileSync("src/components/ask/composer.tsx", "utf8");

describe("a tray chip's link and preview", () => {
  it("links the record's name in the chip's own ink, underlined on hover and focus, never blue (C4)", () => {
    expect(chip).toMatch(/className="rounded-xs underline-offset-2 hover:underline focus-visible:underline focus-visible:focus-ring"/);
    expect(chip).not.toMatch(/text-link|text-blue|TextLink/);
    expect(chip).toMatch(/aria-label=\{`\$\{shown\}\. Opens on \$\{ITEM_PAGE\[pin\.kind\]\}`\}/);
    expect(chip).toMatch(/href=\{keepAsk\(path, ask\)\}/);
  });

  it("keeps the remove button's own name (C4)", () => {
    expect(composer).toMatch(/label=\{`Remove \$\{KIND_WORD\[pin\.kind\]\} · \$\{pin\.label\}`\}>\s+<PinLink pin=\{pin\} \/>/);
  });

  it("says it is reading in one still line, never a skeleton (C5)", () => {
    expect(chip).toMatch(/<p className="text-meta text-tertiary">Reading…<\/p>/);
    expect(chip).not.toMatch(/Skeleton|animate-pulse|Shimmer/);
  });

  it("marks words from outside TSI as whose they are, in the reading face inside the mark (C2)", () => {
    expect(chip).toMatch(/<OutsideWords from=\{WHOSE\[preview\.words\.outside\] \?\? "outside TSI's"\}>\s+<span className="font-reading break-words">/);
  });

  it("reads the record on the server, never from the chip", () => {
    expect(chip).toMatch(/fetch\(`\/api\/ask\/item\?\$\{query\}`, \{ cache: "no-store" \}\)/);
    expect(chip).not.toMatch(/pin\.label\b[^`]*fetch/);
  });
});
