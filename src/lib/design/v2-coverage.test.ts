import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { ASK_HAND_BUILT, BARE_SECTIONS, FLAT_SECTIONS, HAND_BUILT_CARDS, OFF_SYSTEM_COLOURS, OWN_CARD_COMPONENTS, PAGE_COVERAGE, RAW_SHADOWS } from "./v2-coverage";

/**
 * D-206 everywhere (DESIGN.md, "The screen rules"): every page says whether it wears the visual system,
 * and the ways a screen drifts off it are caught here. Each baseline in v2-coverage.ts lists the files
 * still drawn the older way; it may only shrink, so a fixed file must come off its list.
 */
const src = join(process.cwd(), "src");
const rel = (path: string) => relative(src, path).split(sep).join("/");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

const files = sources(src)
  .map((path) => ({ file: rel(path), text: readFileSync(path, "utf8") }))
  .filter(({ file }) => !file.startsWith("components/ui/"));

/** Every quoted string on one line: class lists live in these, comments don't. */
const strings = (text: string) => [...text.matchAll(/(["'`])([^"'`\n]*)\1/g)].map((m) => m[2]);
const has = (classes: string, token: string) => new RegExp(`(?<![\\w-])${token}(?![\\w-])`).test(classes);

/** The colour names globals.css defines (`--color-*`), so `bg-blue-600` passes and `bg-blue-500` doesn't. */
const TOKENS = new Set([...readFileSync(join(src, "app/globals.css"), "utf8").matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]));
const PALETTE = "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|white|black";
const COLOUR_UTILITY = new RegExp(`(?<![\\w-])(?:bg|text|border(?:-[trblxy])?|ring|outline|fill|stroke|from|via|to|divide|decoration|accent|caret)-((?:${PALETTE})(?:-\\d{2,3})?)(?:\\/\\d+)?(?![\\w-])`, "g");
const BRACKET_COLOUR = /-\[(?:#|oklch\(|rgba?\(|hsla?\()/;

function offenders(test: (text: string) => boolean): string[] {
  return files.filter(({ text }) => test(text)).map(({ file }) => file).sort();
}

describe("design v2 coverage", () => {
  it("lists every page, and only pages that exist", () => {
    const pages = sources(join(src, "app"))
      .filter((path) => path.endsWith(`${sep}page.tsx`))
      .map((path) => rel(path).replace(/^app\//, "").replace(/\/?page\.tsx$/, ""))
      .sort();
    expect(Object.keys(PAGE_COVERAGE).sort()).toEqual(pages);
  });

  it("keeps a page marked v2 out of every baseline", () => {
    const baselines = new Set([...ASK_HAND_BUILT, ...HAND_BUILT_CARDS, ...OWN_CARD_COMPONENTS, ...FLAT_SECTIONS, ...OFF_SYSTEM_COLOURS, ...RAW_SHADOWS]);
    const known = new Set(files.map(({ file }) => file));
    // A page is what it draws, so its own .tsx imports count too, one level down (an `@/` path or one
    // beside it): a v2 page that still mounts a hand-built card isn't done.
    const drawn = (page: string) => {
      const text = readFileSync(join(src, page), "utf8");
      const imports = [...text.matchAll(/from\s+"(@\/[^"]+|\.\.?\/[^"]+)"/g)].map((m) => {
        const spec = m[1];
        const base = spec.startsWith("@/") ? spec.slice(2) : join(page, "..", spec).split(sep).join("/");
        return [`${base}.tsx`, `${base}/index.tsx`].find((f) => known.has(f));
      });
      return [page, ...imports.filter((f): f is string => !!f)];
    };
    const done = Object.entries(PAGE_COVERAGE)
      .filter(([, c]) => c === "v2")
      .flatMap(([route]) => drawn(`app/${route ? `${route}/` : ""}page.tsx`).map((file) => `${route}: ${file}`));
    expect(done.filter((entry) => baselines.has(entry.split(": ")[1]))).toEqual([]);
  });

  it("draws every card with the shared Card", () => {
    // A heuristic, read off class strings: a rounded-md/lg/xl box with a solid border and either the
    // surface fill or the raised shadow. A dashed box (an empty or suggested state) and a pill are not
    // cards; a card assembled across several strings or from a variable will pass unseen.
    const handBuilt = (text: string) =>
      strings(text).some(
        (c) => /(?<![\w-])rounded-(md|lg|xl)(?![\w-])/.test(c) && has(c, "border") && !has(c, "border-dashed") && (has(c, "bg-surface") || has(c, "shadow-raised")),
      );
    // The card itself, the work panel the cards sit on, and the Document's sheet (paper, not a card).
    const own = new Set(["components/tsi/card.tsx", "components/shell/app-shell.tsx", "components/tsi/sheet.tsx"]);
    expect(offenders(handBuilt).filter((f) => !own.has(f))).toEqual([...HAND_BUILT_CARDS].sort());
  });

  it("draws Ask's cards with the shared Card", () => {
    const boxed = (text: string) => strings(text).some((c) => /(?<![\w-])rounded-(md|lg|xl)(?![\w-])/.test(c) && has(c, "border"));
    expect(offenders(boxed).filter((f) => f.startsWith("components/ask/"))).toEqual([...ASK_HAND_BUILT].sort());
  });

  it("has one card component", () => {
    expect(offenders((text) => /(?:function|const)\s+Card\b/.test(text)).filter((f) => f !== "components/tsi/card.tsx")).toEqual([...OWN_CARD_COMPONENTS].sort());
  });

  it("keeps the Document's sheet to the Document", () => {
    // The sheet is exempt from the card check above; a second user would make it a card by another name.
    expect(offenders((text) => /from "@\/components\/tsi\/sheet"/.test(text))).toEqual(["components/write/document-view.tsx"]);
  });

  it("puts sections in cards, not straight on the panel", () => {
    expect(offenders((text) => /<SectionHeading[\s>]/.test(text))).toEqual([...FLAT_SECTIONS].sort());
  });

  it("draws bare sections only on the pages that moved to them", () => {
    expect(offenders((text) => /from "@\/components\/tsi\/section"/.test(text))).toEqual([...BARE_SECTIONS].sort());
  });

  it("takes every colour from the theme", () => {
    const off = (text: string) =>
      strings(text).some((c) => [...c.matchAll(COLOUR_UTILITY)].some((m) => !TOKENS.has(m[1])) || BRACKET_COLOUR.test(c));
    expect(offenders(off)).toEqual([...OFF_SYSTEM_COLOURS].sort());
  });

  it("raises things with the theme's two shadows", () => {
    const raw = (text: string) => strings(text).some((c) => /(?<![\w-])shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?(?![\w-])/.test(c));
    expect(offenders(raw)).toEqual([...RAW_SHADOWS].sort());
  });
});
