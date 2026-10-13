import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ActionDef } from "./define";
import { ACT_PAGE } from "./act-page";
import { NO_CONFIRM_CARD } from "./cards";
import { REGISTRY } from "./registry";

/**
 * The registry is one object spread from each area's `*_ACTIONS`, so two areas defining the same
 * name would keep the later one without a word. Every table keyed by an act's name is held to it
 * too: a renamed act whose old name stays in a table breaks silently otherwise.
 */
const source = readFileSync(join(process.cwd(), "src", "lib", "actions", "registry.ts"), "utf8");
const spread = [...source.matchAll(/^\s*\.\.\.(\w+_ACTIONS),$/gm)].map((m) => m[1]);
const from = new Map([...source.matchAll(/^import \{ (\w+_ACTIONS) \} from "([^"]+)";$/gm)].map((m) => [m[1], m[2]] as const));

describe("the act registry", () => {
  it("spreads every area it imports, once", () => {
    expect(spread.length).toBeGreaterThan(20);
    expect([...spread].sort()).toEqual([...from.keys()].sort());
    expect(new Set(spread).size).toBe(spread.length);
  });

  it("loses no act to another area's of the same name", async () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const area of spread) {
      const mod = (await import(/* @vite-ignore */ from.get(area)!)) as Record<string, Record<string, unknown>>;
      for (const name of Object.keys(mod[area])) {
        if (seen.has(name)) twice.push(`${name}: ${seen.get(name)} and ${area}`);
        seen.set(name, area);
      }
    }
    expect(twice).toEqual([]);
    expect(seen.size).toBe(Object.keys(REGISTRY).length);
  });

  it("keys every act by its own name", () => {
    const misnamed = Object.entries(REGISTRY as Record<string, ActionDef>).filter(([key, def]) => def.name !== key).map(([key, def]) => `${key} is ${def.name}`);
    expect(misnamed).toEqual([]);
  });

  it("has every act the other tables name", () => {
    const defined = (name: string) => Object.hasOwn(REGISTRY, name);
    expect(Object.keys(ACT_PAGE).filter((n) => !defined(n))).toEqual([]);
    expect(NO_CONFIRM_CARD.filter((n) => !defined(n))).toEqual([]);
  });
});
