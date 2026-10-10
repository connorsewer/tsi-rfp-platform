import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isServerActionFile, scanProblems, scanServerActions, servedDefinitions, unreadExports } from "@/lib/shell/action-scan";
import { NOT_YET } from "./parity-baseline";
import { ASK_EXCLUDED, parityProblems } from "./parity";
import { REGISTRY } from "./registry";

/**
 * D-181: parity is a build rule. Every exported server action serves a definition (`serverAction("name", …)`),
 * or has a line in ASK_EXCLUDED with its reason. The actions that were here before step 0a wait on
 * the baseline as "not yet", and it only shrinks: convert an area and take its lines off.
 */
const NOT_YET_CEILING = 190; // Lower it with each area converted. Raising it is what this guard exists to stop.

const defined = new Set(Object.keys(REGISTRY));

describe("Ask parity (WO-ask step 0a)", () => {
  const actions = scanServerActions(join(process.cwd(), "src"));

  it("finds the server actions, and the converted ones by the definition they serve", () => {
    expect(Object.keys(actions).length).toBeGreaterThan(200);
    expect(actions["app/rfps/[rfp_id]/plan/actions.ts submitTaskOwner"]).toBe("plan_assign_task");
  });

  it("reads every export of every action file, so none slips past the guard unseen", () => {
    expect(scanProblems(join(process.cwd(), "src"))).toEqual([]);
  });

  it("names the export forms it can't read, rather than passing them", () => {
    const file = [
      '"use server";',
      'export const a: Fn = serverAction("plan_add_task", (x) => x);',
      'export const b = serverAction<"plan_add_task">("plan_add_task", (x) => x);',
      "export default async function c() {}",
      'export { d } from "./impl";',
      "export const e = async <T,>(x: T) => x;",
      "export type Shape = { ok: true };",
      "export async function fine() {}",
      'export const alsoFine = serverAction("plan_add_task", (x) => x);',
    ].join("\n");
    expect(unreadExports(file)).toEqual([
      'export const a: Fn = serverAction("plan_add_task", (x) => x);',
      'export const b = serverAction<"plan_add_task">("plan_add_task", (x) => x);',
      "export default async function c() {}",
      'export { d } from "./impl";',
      "export const e = async <T,>(x: T) => x;",
    ]);
    expect(isServerActionFile('// The actions.\n/* more */\n"use server";\nexport async function a() {}')).toBe(true);
    expect(isServerActionFile('import x from "y";\n"use server";')).toBe(false);
  });

  it("fails closed on a tree with an unread export or a directive inside a function", () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-"));
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "app", "actions.ts"), '"use server";\nexport default async function a() {}\nexport async function b() {}\n');
    writeFileSync(join(dir, "app", "page.tsx"), 'export default function Page() {\n  async function act() {\n    "use server";\n  }\n  return act;\n}\n');
    writeFileSync(join(dir, "app", "notes.ts"), '// A file that only mentions "use server" in a comment is not an action file.\nexport const x = 1;\n');
    expect(scanProblems(dir)).toEqual([expect.stringContaining("app/actions.ts: export default async function a()"), expect.stringContaining('app/page.tsx: "use server" inside a function')]);
  });

  it("gives every exported action a definition, a stated reason to leave it out, or a baseline line", () => {
    expect(parityProblems({ actions, defined, excluded: ASK_EXCLUDED, notYet: NOT_YET })).toEqual([]);
  });

  it("fails an action with no definition", () => {
    const problems = parityProblems({ actions: { "app/x/actions.ts newThing": null }, defined, excluded: {}, notYet: [] });
    expect(problems).toEqual([expect.stringContaining("app/x/actions.ts newThing has no definition")]);
  });

  it("fails an action that names a definition nobody registered", () => {
    expect(parityProblems({ actions: { "app/x/actions.ts a": "no_such_action" }, defined, excluded: {}, notYet: [] })).toEqual([expect.stringContaining('"no_such_action"')]);
  });

  it("fails a baseline line for an action that is gone or now defined, so the list shrinks", () => {
    expect(parityProblems({ actions: { "app/x/actions.ts a": "plan_add_task" }, defined, excluded: {}, notYet: ["app/x/actions.ts a", "app/x/actions.ts gone"] })).toHaveLength(2);
  });

  it("never lets the baseline grow", () => {
    expect([...NOT_YET].sort()).toEqual([...NOT_YET]);
    expect(new Set(NOT_YET).size).toBe(NOT_YET.length);
    expect(NOT_YET.length).toBe(NOT_YET_CEILING);
  });

  it("sees `export const x = serverAction(…)`, which the old pattern couldn't (H3)", () => {
    const code = `"use server";\nexport const a = serverAction(\n  "plan_add_task",\n  (rfp_id: string) => ({ rfp_id }),\n);\nexport async function b() { return 1; }\n`;
    expect([...servedDefinitions(code)]).toEqual([["a", "plan_add_task"]]);
  });
});
