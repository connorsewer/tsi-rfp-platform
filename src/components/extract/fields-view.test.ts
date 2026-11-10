import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearNotStated } from "./fields-view";

describe("the not stated line's Undo", () => {
  it("takes the mark off", async () => {
    const act = vi.fn((...args: [rfp_id: string, extracted_field_id: string, undo?: boolean]) => Promise.resolve({ ok: true as const, message: args[0] }));
    await clearNotStated(act)("rfp-1", "field-1");
    expect(act).toHaveBeenCalledWith("rfp-1", "field-1", true);
  });

  it("reaches the act only through clearNotStated, so a bare call cannot put the mark on instead", () => {
    const source = readFileSync(path.join(__dirname, "fields-view.tsx"), "utf8");
    const line = source.slice(source.indexOf("function NotStatedLine("), source.indexOf("\n}\n", source.indexOf("function NotStatedLine(")));
    expect(line).toContain("clearNotStated(act)(rfpId, f.id)");
    expect(line).not.toMatch(/[^(]\bact\(/);
  });
});
