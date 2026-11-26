import { describe, expect, it } from "vitest";
import type { Evidence } from "@/lib/evidence/load";
import { EVIDENCE_SHAPE } from "@/lib/evidence/shape";
import { needsRead, shownFromMemory } from "./evidence-fit";

// What an old memory module hands the panel in a tab open across the D-574 deploy: a fact read before it, unstamped.
const before574 = { kind: "fact", fact: { fact_id: "f1" }, delete_refused: null } as unknown as Evidence;
const now = { kind: "missing", message: "Headcount", shape: EVIDENCE_SHAPE } as unknown as Evidence;

describe("what the evidence panel shows from its memory", () => {
  it("reads a fact held from before the deploy again, and never shows it, fresh or kept", () => {
    expect(needsRead(before574)).toBe(true);
    expect(shownFromMemory(before574, undefined)).toBeUndefined();
    expect(shownFromMemory(undefined, before574)).toBeUndefined();
  });

  it("shows a read in this shape, fresh before kept, and skips a kept one in another shape", () => {
    expect(needsRead(now)).toBe(false);
    expect(shownFromMemory(now, before574)).toBe(now);
    expect(shownFromMemory(before574, now)).toBe(now);
    expect(needsRead(undefined)).toBe(true);
  });
});
