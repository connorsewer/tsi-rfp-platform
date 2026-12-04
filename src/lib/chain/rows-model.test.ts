import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** D-604. The model names the code it stands for; a rename or a deletion there must change the model too. */
describe("the RFP rows lock model names code that still exists", () => {
  const spec = fs.readFileSync(path.join(process.cwd(), "models", "rfp-reads", "RfpRowsLock.tla"), "utf8");
  const header = spec.slice(spec.indexOf("Names follow the code:"), spec.indexOf("Jobs are rows"));
  const files = [...header.matchAll(/src\/[\w/.-]+\.ts/g)].map((m) => m[0]);
  const names = [...new Set([...header.matchAll(/\b(?:[a-z]+[A-Z]\w*|[A-Z][A-Z_]{3,})\b/g)].map((m) => m[0]))];

  it("lists the files it follows, and each exists", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !fs.existsSync(path.join(process.cwd(), f)))).toEqual([]);
  });

  it("finds each name it uses in those files", () => {
    const code = files.map((f) => fs.readFileSync(path.join(process.cwd(), f), "utf8")).join("\n");
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n) => !new RegExp(`\\b${n}\\b`).test(code)), "Update models/rfp-reads/RfpRowsLock.tla and run npm run verify:reads").toEqual([]);
  });
});
