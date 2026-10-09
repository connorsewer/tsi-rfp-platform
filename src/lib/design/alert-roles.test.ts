import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * G-34 (docs/ui/accessibility.md): role="alert" interrupts a screen reader, so it is kept for an error,
 * a failure or a refusal the person must act on now. A confirmation, a progress note, a count, an empty
 * state or a warning given in advance is role="status" (polite). Every alert region below was read and
 * judged an error. A new one must be drawn in the error colour (below), so a progress or info line can't
 * slip in as an alert; no per-file count, so adding a real error region needs no edit here.
 */
/** Alerts that are not drawn in the error colour: the two page-level failures and Ask's composer line (another thread's file). */
const UNCOLOURED = new Set(["app/error.tsx", "app/global-error.tsx", "components/ask/ask-panel.tsx"]);

const ALERT = /role=(?:"alert"|\{[^}]*"alert")/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("alert and status regions", () => {
  it("never uses aria-live=\"assertive\"; a polite region is role=\"status\"", () => {
    const offenders = files.filter(({ text }) => /aria-live=["{]?["']?assertive/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("draws an alert in the error colour, literal or picked by a condition, so what is announced as an error looks like one", () => {
    const offenders = files
      .filter(({ file }) => !UNCOLOURED.has(file))
      .flatMap(({ file, text }) =>
        [...text.matchAll(ALERT)]
          .filter((m) => {
            const start = text.lastIndexOf("<", m.index);
            const tag = text.slice(start, text.indexOf(">", m.index));
            return !/(?<![\w-])text-(gov-contradicts|destructive)(?![\w-])/.test(tag);
          })
          .map((m) => `${file}:${text.slice(0, m.index).split("\n").length}`),
      );
    expect(offenders).toEqual([]);
  });
});
