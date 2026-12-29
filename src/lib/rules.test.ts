import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONVENTIONS, RULES } from "./rules";

const CODE = /\.(?:tsx?|mjs|cjs|js)$/;
const RULE_CITE = /\brules\.ts rule (\d+)/g;
const CONVENTION_CITE = /\bCONVENTIONS\.(\w+)/g;
const OLD_CITE = /\bAGENTS(?:\.md)?\b/;

function trackedCode(): string[] {
  const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
  return files.filter((f) => CODE.test(f) && !f.endsWith("src/lib/rules.test.ts"));
}

/** Every citation in a file that names no entry in rules.ts. */
function deadCitations(text: string): string[] {
  const dead: string[] = [];
  for (const m of text.matchAll(RULE_CITE)) if (!(m[1] in RULES)) dead.push(m[0]);
  for (const m of text.matchAll(CONVENTION_CITE)) if (!(m[1] in CONVENTIONS)) dead.push(m[0]);
  const old = text.split("\n").find((line) => OLD_CITE.test(line));
  if (old) dead.push(old.trim());
  return dead;
}

describe("citations of the rules (rules.ts)", () => {
  it("finds a rule or convention that rules.ts does not have", () => {
    expect(deadCitations("// rules.ts rule 13 and CONVENTIONS.nope")).toEqual(["rules.ts rule 13", "CONVENTIONS.nope"]);
    expect(deadCitations("// rules.ts rule 12, CONVENTIONS.comments")).toEqual([]);
    expect(deadCitations("// as AGENTS.md rule 7 says")).toEqual(["// as AGENTS.md rule 7 says"]);
  });

  it("every citation in the code names an entry that exists", () => {
    const dead = trackedCode().flatMap((f) => deadCitations(readFileSync(f, "utf8")).map((c) => `${f}: ${c}`));
    expect(dead, "point the citation at an entry in src/lib/rules.ts, or add the entry").toEqual([]);
  }, 60_000);
});
