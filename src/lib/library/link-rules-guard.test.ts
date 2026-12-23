import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { policy } from "@/config/policy";
import { LINK_RULES } from "./fact-links";

/**
 * D-085: the links backstop reads a link change under the same LINK_RULES as a save that skipped its
 * refresh. This code decides which links an answer gets, so a change to it fails here until LINK_RULES
 * is raised (the first check after the deploy is then quiet). Raise it by one and record both values.
 * A fixed set of answers alone missed D-622, and its deploy logged a missed write for 50 answers.
 * Comments and blank lines are left out, so a comment cut alone never asks for a new version.
 */
const code_of = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"))
    .join("\n");
const code = [
  code_of(readFileSync("src/lib/library/fact-link-rules.ts", "utf8")),
  code_of(readFileSync("src/lib/governance/certifications.ts", "utf8")),
  code_of(readFileSync("src/lib/governance/standards.ts", "utf8")),
  code_of(readFileSync("src/lib/governance/certification-set.ts", "utf8")),
  code_of(readFileSync("src/lib/governance/certifications-fact.ts", "utf8")),
  code_of(readFileSync("src/lib/facts/resolve.ts", "utf8")),
  JSON.stringify(policy.governance.blocked_certification_claims),
];

describe("link rules guard (D-085)", () => {
  it("the code that decides fact links is the code LINK_RULES was recorded for", () => {
    const fingerprint = createHash("sha256").update(code.join("\u0000")).digest("hex").slice(0, 16);
    expect({ rules: LINK_RULES, code: fingerprint }).toEqual({ rules: 5, code: "fb822e0a8e07ae1e" });
  });
});
