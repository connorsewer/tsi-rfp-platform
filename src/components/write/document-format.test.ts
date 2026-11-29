import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HIT_Y } from "@/components/ui/hit-area";

describe("Show the passage (D-575 PR C)", () => {
  const src = readFileSync(new URL("./document-format.tsx", import.meta.url), "utf8");
  it("is 44 px tall to a touch through an ::after hit area, so the muted line keeps its height", () => {
    expect(src).toContain("className={`${LINK_INLINE} ${HIT_Y}`}");
    expect(HIT_Y).toContain("pointer-coarse:after:absolute");
    expect(HIT_Y).toContain("pointer-coarse:after:h-[max(100%,2.75rem)]");
    expect(HIT_Y).not.toMatch(/(^|\s)pointer-coarse:(p|py|h|min-h)-/);
  });
});
