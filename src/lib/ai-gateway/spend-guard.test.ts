import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WO-ask step 0b (D-182): no provider call skips the spend check. A language model only comes from
 * `checkedModel`, which puts the check in front of every step; an embedding batch calls it itself.
 * Each rule names the files allowed to break it, so a new way to reach a provider fails here first.
 */

const ROOT = process.cwd();
function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
const files = ["src", "scripts", "evals"].flatMap((d) => sources(join(ROOT, d))).map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, "utf8") }));
const where = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();

const GATEWAY = "src/lib/ai-gateway";

describe("no provider call skips the spend check", () => {
  it("makes language models only in checkedModel", () => {
    expect(where(/\bresolveModel\(/)).toEqual([`${GATEWAY}/checked-model.ts`, `${GATEWAY}/providers.ts`]);
  });

  it("reaches a provider's SDK only in the provider registry and the embedder", () => {
    expect(where(/from\s+["']@ai-sdk\/(?!provider)[\w-]+["']/)).toEqual([`${GATEWAY}/embed.ts`, `${GATEWAY}/providers.ts`]);
  });

  it("names no model by a string, which would go around the registry", () => {
    expect(files.filter((f) => /from\s+["']ai["']/.test(f.text) && /\bmodel:\s*["'`]/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it("calls a model only where the model came from checkedModel", () => {
    const calls = where(/\b(generateObject|generateText|streamText|streamObject|ToolLoopAgent|Agent)\s*[(<{]/).filter((p) => files.find((f) => f.path === p)!.text.match(/from\s+["']ai["']/));
    for (const path of calls) expect(files.find((f) => f.path === path)!.text, path).toMatch(/import\s*\{[^}]*\bcheckedModel\b[^}]*\}\s*from\s*["'](\.\/|@\/lib\/ai-gateway\/)checked-model["']/);
    expect(calls).toContain(`${GATEWAY}/gateway.ts`);
    expect(calls).toContain(`${GATEWAY}/judge.ts`);
  });

  it("embeds only in the embedder, after the check", () => {
    expect(where(/\bembedMany\(|\bembed\(\{/)).toEqual([`${GATEWAY}/embed.ts`]);
    const text = files.find((f) => f.path === `${GATEWAY}/embed.ts`)!.text;
    expect(text.indexOf("await ensureSpendAllowed(")).toBeGreaterThan(-1);
    expect(text.indexOf("await ensureSpendAllowed(")).toBeLessThan(text.indexOf("await embedMany("));
  });
});
