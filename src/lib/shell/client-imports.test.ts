import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { clientImportBreaks, type ReadFile } from "./client-imports";

const ROOT = process.cwd();

function codeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return codeFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [relative(ROOT, path).split(sep).join("/")] : [];
  });
}

const fromDisk: ReadFile = (repoPath) => {
  const path = join(ROOT, repoPath);
  return existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
};

const inMemory =
  (files: Record<string, string>): ReadFile =>
  (path) =>
    files[path];

describe("client imports (D-588)", () => {
  it("no client file's imports reach server code, so the Next build does not fail on it", () => {
    const breaks = clientImportBreaks(codeFiles(join(ROOT, "src")), fromDisk);
    expect(breaks.map((b) => `${b.chain.join(" -> ")} imports ${b.imports}`)).toEqual([]);
    // It parses about a thousand files: three seconds alone, seven beside the rest of the suite.
  }, 60_000);

  it("finds node:fs three files down from a client file, and names the chain", () => {
    const read = inMemory({
      "src/components/a.tsx": `"use client";\nimport { label } from "@/lib/label";\nexport const A = () => label;`,
      "src/lib/label.ts": `import { rows } from "./rows";\nexport const label = rows.length;`,
      "src/lib/rows.ts": `import { readFileSync } from "node:fs";\nexport const rows = [readFileSync];`,
    });
    expect(clientImportBreaks(["src/components/a.tsx"], read)).toEqual([{ chain: ["src/components/a.tsx", "src/lib/label.ts", "src/lib/rows.ts"], imports: "node:fs" }]);
  });

  it("finds a module marked server-only, and code reached through export-from and import()", () => {
    const read = inMemory({
      "src/a.tsx": `"use client";\nexport { x } from "./b";`,
      "src/b.ts": `export const x = () => import("./c");`,
      "src/c.ts": `import "server-only";`,
    });
    expect(clientImportBreaks(["src/a.tsx"], read)).toEqual([{ chain: ["src/a.tsx", "src/b.ts", "src/c.ts"], imports: "server-only" }]);
  });

  it("finds next/headers and the database package", () => {
    const read = inMemory({
      "src/a.tsx": `"use client";\nimport { me } from "./me";\nimport { db } from "./db";`,
      "src/me.ts": `import { cookies } from "next/headers";\nexport const me = cookies;`,
      "src/db.ts": `import Database from "better-sqlite3";\nexport const db = Database;`,
    });
    expect(clientImportBreaks(["src/a.tsx"], read)).toEqual([{ chain: ["src/a.tsx", "src/me.ts"], imports: "next/headers" }]);
    expect(clientImportBreaks(["src/a.tsx"], inMemory({ "src/a.tsx": `"use client";\nimport "./db";`, "src/db.ts": `import Database from "better-sqlite3";` }))).toEqual([
      { chain: ["src/a.tsx", "src/db.ts"], imports: "better-sqlite3" },
    ]);
  });

  it("does not follow type-only imports, server actions, or files that are not client files", () => {
    const read = inMemory({
      "src/a.tsx": `"use client";\nimport type { Db } from "./db";\nimport { type Row } from "./db";\nimport { save } from "./actions";`,
      "src/actions.ts": `"use server";\nimport { db } from "./db";\nexport async function save() { return db; }`,
      "src/db.ts": `import fs from "node:fs";\nexport const db = fs;\nexport type Db = typeof fs;\nexport type Row = string;`,
      "src/server-page.tsx": `import { db } from "./db";\nexport default function Page() { return db; }`,
    });
    expect(clientImportBreaks(["src/a.tsx", "src/server-page.tsx"], read)).toEqual([]);
  });
});
