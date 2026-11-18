import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mayAdminister, mayEdit, mayRun } from "./may";

describe("D-536 may", () => {
  it("lets writers and super admins edit, and keeps viewers read-only", () => {
    expect([mayEdit("writer"), mayEdit("super_admin"), mayEdit("viewer")]).toEqual([true, true, false]);
  });
  it("keeps administering to super admins", () => {
    expect([mayAdminister("writer"), mayAdminister("super_admin"), mayAdminister("viewer")]).toEqual([false, true, false]);
  });
  it("runs a writer's act for any editor and a super admin's act for a super admin alone", () => {
    expect([mayRun("writer", "writer"), mayRun("writer", "viewer"), mayRun("super_admin", "writer"), mayRun("super_admin", "super_admin")]).toEqual([true, false, false, true]);
  });
});

// D-536: "may this role edit" has one answer. A check that spells it out by hand (writer or super admin)
// is a second rule that can drift from it, so the tree holds none; a query over accounts may list the roles.
describe("one rule for who edits", () => {
  const SPELLED = /role\s*===\s*"super_admin"\s*\|\|[^;\n]*role\s*===\s*"writer"|role\s*===\s*"writer"\s*\|\|[^;\n]*role\s*===\s*"super_admin"|role\s*!==\s*"writer"\s*&&[^;\n]*role\s*!==\s*"super_admin"/;
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });

  it("spells out who edits nowhere but lib/auth/may", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .filter((p) => !p.endsWith(join("lib", "auth", "may.ts")))
      .flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((line, i) => (SPELLED.test(line) && !line.includes("inArray(") ? [`${p.slice(src.length + 1)}:${i + 1}`] : [])));
    expect(offenders).toEqual([]);
  });
});
