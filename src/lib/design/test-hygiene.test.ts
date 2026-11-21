import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { fixedWaits, namedSourceReads } from "./test-hygiene";
import { FIXED_WAITS_LEFT, RULE_GUARDS, SOURCE_READERS_LEFT } from "./test-hygiene-left";

/** AGENTS.md "Tests guard behavior": no new test reads a source file by name, no new fixed wait, and the lists only go down. */
const ROOT = process.cwd();

function files(dir: string, keep: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : files(path, keep);
    return keep.test(name) ? [relative(ROOT, path).split("\\").join("/")] : [];
  });
}

const exists = (path: string) => existsSync(join(ROOT, path));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Unit tests live in src; browser tests, walk flows and their helpers in tests. */
const BROWSER = files(join(ROOT, "tests"), /\.tsx?$/);
const TESTS = [...files(join(ROOT, "src"), /\.test\.tsx?$/), ...BROWSER];
const readers = new Map(TESTS.map((file) => [file, namedSourceReads(file, read(file), exists)] as const).filter(([, reads]) => reads.length > 0));
const waits = new Map(BROWSER.map((file) => [file, fixedWaits(read(file))] as const).filter(([, n]) => n > 0));

const allowed = (file: string): readonly string[] => RULE_GUARDS[file]?.reads ?? SOURCE_READERS_LEFT[file] ?? [];

describe("tests that read a source file by name", () => {
  it("read only what the list allows: render the component or call the public function instead", () => {
    const extra = [...readers].flatMap(([file, reads]) => reads.filter((path) => !allowed(file).includes(path)).map((path) => `${file} reads ${path}`));
    expect(extra).toEqual([]);
  });

  it("come off test-hygiene-left.ts when a pass stops the read", () => {
    const listed = [...Object.entries(SOURCE_READERS_LEFT), ...Object.entries(RULE_GUARDS).map(([file, g]) => [file, g.reads] as const)];
    const stale = listed.flatMap(([file, reads]) => reads.filter((path) => !(readers.get(file) ?? []).includes(path)).map((path) => `${file}: ${path}`));
    expect(stale).toEqual([]);
  });

  it("that hold a written rule name it", () => {
    const unnamed = Object.entries(RULE_GUARDS)
      .filter(([file, { rule }]) => !exists(file) || !read(file).includes(rule))
      .map(([file, { rule }]) => `${file} (${rule})`);
    expect(unnamed).toEqual([]);
  });

  it("are listed once", () => {
    expect(Object.keys(SOURCE_READERS_LEFT).filter((file) => file in RULE_GUARDS)).toEqual([]);
  });
});

describe("fixed waits in browser tests", () => {
  it("are no more than the list allows: wait on something visible instead", () => {
    const over = [...waits].filter(([file, n]) => n > (FIXED_WAITS_LEFT[file] ?? 0)).map(([file, n]) => `${file} has ${n} (allowed ${FIXED_WAITS_LEFT[file] ?? 0})`);
    expect(over).toEqual([]);
  });

  it("come off test-hygiene-left.ts when one is replaced", () => {
    const fewer = Object.entries(FIXED_WAITS_LEFT)
      .filter(([file, n]) => (waits.get(file) ?? 0) < n)
      .map(([file, n]) => `${file}: ${waits.get(file) ?? 0}, listed ${n}`);
    expect(fewer).toEqual([]);
  });
});

describe("namedSourceReads", () => {
  const has = (path: string) => ["src/a/view.tsx", "src/a/other.ts", "src/app/globals.css", "src/lib/b/x.ts"].includes(path);
  const reads = (text: string) => namedSourceReads("src/a/view.test.ts", text, has);

  it("finds a file read by repo path, by parts, by a path under src, or by its name beside the test", () => {
    const text = [
      `const a = readFileSync("src/a/view.tsx", "utf8");`,
      `const b = fs.readFileSync(join(process.cwd(), "src", "lib", "b", "x.ts"));`,
      `const c = readFileSync(join(src, "app/globals.css"));`,
      `const d = await readFile(join(__dirname, "other.ts"), "utf8");`,
    ].join("\n");
    expect(reads(text)).toEqual(["src/a/other.ts", "src/a/view.tsx", "src/app/globals.css", "src/lib/b/x.ts"]);
  });

  it("finds a read through a local helper, a root template or a raw import", () => {
    expect(reads(`const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");\nsrc("src/a/view.tsx");`)).toEqual(["src/a/view.tsx"]);
    expect(reads("function text(p: string) { return readFileSync(p, 'utf8'); }\ntext(`${root}/src/a/other.ts`);")).toEqual(["src/a/other.ts"]);
    expect(reads(`import view from "@/a/view.tsx?raw";`)).toEqual(["src/a/view.tsx"]);
  });

  it("is not fooled by a folder walk, a comment, a title, an import or a mock", () => {
    const text = [
      `import { x } from "./other.ts";`,
      `import {\n  y,\n} from "./view.tsx";`,
      `vi.mock("src/a/view.tsx");`,
      `// glob( and readdirSync( in a comment`,
      `describe("view.tsx", () => {});`,
      `for (const f of readdirSync("src")) readFileSync(join("src", f));`,
      "readFileSync(`src/a/${name}.tsx`);",
      `const a = readFileSync("src/a/view.tsx");`,
    ].join("\n");
    expect(reads(text)).toEqual(["src/a/view.tsx"]);
  });

  it("does not count files that do not exist, or the test itself", () => {
    expect(namedSourceReads("src/a/view.test.ts", `readFileSync("src/a/gone.tsx");\nreadFileSync("src/a/view.test.ts");`, (p) => has(p) || p === "src/a/view.test.ts")).toEqual([]);
  });
});

describe("fixedWaits", () => {
  it("counts each waitForTimeout call", () => {
    expect(fixedWaits(`await page.waitForTimeout(500);\nawait other.waitForTimeout (1_000);\nawait expect(x).toBeVisible();`)).toBe(2);
  });
});
