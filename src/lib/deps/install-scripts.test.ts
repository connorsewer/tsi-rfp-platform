import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// G-06: a package that runs code on install is named here on purpose, so a new one is a reviewed change.
const BUILDS_ON_INSTALL = new Set(["better-sqlite3", "esbuild", "fsevents", "unrs-resolver"]);

describe("install scripts in the lockfile (G-06)", () => {
  it("only the allowed packages run a script on install", () => {
    const lock = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package-lock.json"), "utf8")) as { packages: Record<string, { hasInstallScript?: boolean }> };
    const unexpected = Object.entries(lock.packages)
      .filter(([, p]) => p.hasInstallScript)
      .map(([key]) => key.split("node_modules/").at(-1)!)
      .filter((name) => !BUILDS_ON_INSTALL.has(name));
    expect(unexpected).toEqual([]);
  });
});
