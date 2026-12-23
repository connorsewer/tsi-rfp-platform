import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDb } from "./db";
import { keptPerFile } from "./kept-per-file";

it("keeps one value for every connection to a file, and never mixes two databases", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kept-"));
  const a = openDb(path.join(dir, "a.sqlite"));
  const again = openDb(path.join(dir, "a.sqlite"));
  const b = openDb(path.join(dir, "b.sqlite"));
  const [m, n] = [openDb(":memory:"), openDb(":memory:")];
  expect(keptPerFile(a, "x", () => "a")).toBe("a");
  expect(keptPerFile(again, "x", () => "worked out twice")).toBe("a");
  expect(keptPerFile(a, "y", () => "other name")).toBe("other name");
  expect(keptPerFile(b, "x", () => "b")).toBe("b");
  expect(keptPerFile(m, "x", () => "m")).toBe("m");
  expect(keptPerFile(n, "x", () => "n")).toBe("n");
});
